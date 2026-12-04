use crate::win_util::{hwnd_from_isize, RectI};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, VecDeque};
use std::sync::{mpsc, Mutex};
use std::time::{Duration, Instant};
use windows::core::{Interface, BSTR};
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED,
};
use windows::Win32::UI::Accessibility::{
    AutomationElementMode_None, CUIAutomation, CUIAutomation8, IUIAutomation, IUIAutomation2,
    IUIAutomationCacheRequest, IUIAutomationElement, IUIAutomationInvokePattern,
    IUIAutomationScrollPattern, IUIAutomationSelectionItemPattern, IUIAutomationTogglePattern,
    IUIAutomationValuePattern, ScrollAmount_LargeDecrement, ScrollAmount_LargeIncrement,
    ScrollAmount_NoAmount, ScrollAmount_SmallDecrement, ScrollAmount_SmallIncrement,
    UIA_AutomationIdPropertyId, UIA_BoundingRectanglePropertyId, UIA_ClassNamePropertyId,
    UIA_ControlTypePropertyId, UIA_HasKeyboardFocusPropertyId, UIA_InvokePatternId,
    UIA_IsEnabledPropertyId, UIA_IsInvokePatternAvailablePropertyId, UIA_IsOffscreenPropertyId,
    UIA_IsPasswordPropertyId, UIA_IsScrollPatternAvailablePropertyId,
    UIA_IsSelectionItemPatternAvailablePropertyId, UIA_IsTogglePatternAvailablePropertyId,
    UIA_IsValuePatternAvailablePropertyId, UIA_NamePropertyId, UIA_ScrollPatternId,
    UIA_SelectionItemPatternId, UIA_TogglePatternId, UIA_ValuePatternId,
    UIA_ValueValuePropertyId,
};

pub const DEFAULT_UIA_CONNECTION_TIMEOUT_MS: u32 = 800;
pub const DEFAULT_UIA_TRANSACTION_TIMEOUT_MS: u32 = 2000;
pub const DEFAULT_UIA_SNAPSHOT_DEADLINE_MS: u64 = 3500;
pub const DEFAULT_UIA_HARD_TIMEOUT_MS: u64 = 4000;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UiaElementDto {
    #[serde(rename = "ref")]
    pub ref_id: String,
    pub role: String,
    pub name: String,
    #[serde(rename = "automationId")]
    pub automation_id: String,
    #[serde(rename = "className")]
    pub class_name: String,
    pub rect: RectI,
    pub enabled: bool,
    pub focused: bool,
    pub patterns: Vec<String>,
    pub value: Option<String>,
    pub depth: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UiaSnapshotDto {
    pub hwnd: isize,
    #[serde(rename = "focusedElement")]
    pub focused_element: Option<UiaElementDto>,
    pub elements: Vec<UiaElementDto>,
    #[serde(rename = "treeText")]
    pub tree_text: String,
    #[serde(default)]
    pub truncated: bool,
    #[serde(rename = "elapsedMs", default)]
    pub elapsed_ms: u64,
    #[serde(rename = "apartmentModel", default)]
    pub apartment_model: String,
}

enum UiaJob {
    Snapshot {
        hwnd: isize,
        max_nodes: usize,
        max_depth: usize,
        deadline_ms: u64,
        reply: mpsc::SyncSender<Result<UiaSnapshotDto, String>>,
    },
    Act {
        ref_id: String,
        action: String,
        value: Option<String>,
        scroll_dir: Option<String>,
        reply: mpsc::SyncSender<Result<String, String>>,
    },
    Shutdown,
}

/// Windowless Background MTA (`COINIT_MULTITHREADED`) UIA Worker with:
/// - `CLSID_CUIAutomation8` (`IUIAutomation2`) explicit `ConnectionTimeout(800)` & `TransactionTimeout(2000)`
/// - Single-roundtrip `IUIAutomationCacheRequest` (`AutomationElementMode_None`) for read-only snapshot traversal
/// - Bounded wall-clock deadline & visited-node budget
/// - Hard `recv_timeout` + abandon-and-respawn isolation so a wedged target app can NEVER deadlock `cua-engine.exe`
pub struct UiaMtaWorker {
    tx: Mutex<mpsc::Sender<UiaJob>>,
    hard_timeout_ms: u64,
}

impl UiaMtaWorker {
    pub fn spawn() -> Self {
        Self::spawn_with_timeout(DEFAULT_UIA_HARD_TIMEOUT_MS)
    }

    pub fn spawn_with_timeout(hard_timeout_ms: u64) -> Self {
        let tx = spawn_mta_thread();
        Self {
            tx: Mutex::new(tx),
            hard_timeout_ms: hard_timeout_ms.max(200),
        }
    }

    fn respawn_abandoned_worker(&self) {
        if let Ok(mut guard) = self.tx.lock() {
            let _ = guard.send(UiaJob::Shutdown);
            *guard = spawn_mta_thread();
        }
    }

    pub fn snapshot(
        &self,
        hwnd: isize,
        max_nodes: usize,
        max_depth: usize,
    ) -> Result<UiaSnapshotDto, String> {
        let (rtx, rrx) = mpsc::sync_channel(1);
        let deadline_ms = DEFAULT_UIA_SNAPSHOT_DEADLINE_MS.min(self.hard_timeout_ms.saturating_sub(200).max(500));
        {
            let guard = self
                .tx
                .lock()
                .map_err(|_| "UIA MTA 通道锁损坏".to_string())?;
            guard
                .send(UiaJob::Snapshot {
                    hwnd,
                    max_nodes,
                    max_depth,
                    deadline_ms,
                    reply: rtx,
                })
                .map_err(|_| "UIA MTA 工作线程已停止".to_string())?;
        }
        match rrx.recv_timeout(Duration::from_millis(self.hard_timeout_ms)) {
            Ok(res) => res,
            Err(mpsc::RecvTimeoutError::Timeout) => {
                // Abandon wedged MTA worker thread and respawn a fresh one so subsequent calls recover!
                self.respawn_abandoned_worker();
                Err(format!(
                    "UIA_TIMEOUT: uia_snapshot 超过硬超时 {}ms，已放弃卡死工作线程并重建 MTA 通道",
                    self.hard_timeout_ms
                ))
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => {
                self.respawn_abandoned_worker();
                Err("UIA MTA 快照工作线程异常断开，已重建".to_string())
            }
        }
    }

    pub fn act(
        &self,
        ref_id: String,
        action: String,
        value: Option<String>,
        scroll_dir: Option<String>,
    ) -> Result<String, String> {
        let (rtx, rrx) = mpsc::sync_channel(1);
        {
            let guard = self
                .tx
                .lock()
                .map_err(|_| "UIA MTA 通道锁损坏".to_string())?;
            guard
                .send(UiaJob::Act {
                    ref_id,
                    action,
                    value,
                    scroll_dir,
                    reply: rtx,
                })
                .map_err(|_| "UIA MTA 工作线程已停止".to_string())?;
        }
        match rrx.recv_timeout(Duration::from_millis(self.hard_timeout_ms)) {
            Ok(res) => res,
            Err(mpsc::RecvTimeoutError::Timeout) => {
                self.respawn_abandoned_worker();
                Err(format!(
                    "UIA_TIMEOUT: uia_act 超过硬超时 {}ms，已放弃卡死工作线程并重建 MTA 通道",
                    self.hard_timeout_ms
                ))
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => {
                self.respawn_abandoned_worker();
                Err("UIA MTA 动作工作线程异常断开，已重建".to_string())
            }
        }
    }

    pub fn shutdown(&self) {
        if let Ok(guard) = self.tx.lock() {
            let _ = guard.send(UiaJob::Shutdown);
        }
    }
}

fn spawn_mta_thread() -> mpsc::Sender<UiaJob> {
    let (tx, rx) = mpsc::channel::<UiaJob>();
    std::thread::Builder::new()
        .name("AgyCua-UiaMTA".into())
        .spawn(move || unsafe {
            // Microsoft-recommended windowless background MTA COM apartment for UIA clients
            let _ = CoInitializeEx(None, COINIT_MULTITHREADED);

            // Instantiate CUIAutomation8 (IUIAutomation2) and set explicit COM timeouts!
            let automation: Option<IUIAutomation> = match CoCreateInstance::<_, IUIAutomation2>(
                &CUIAutomation8,
                None,
                CLSCTX_INPROC_SERVER,
            ) {
                Ok(uia2) => {
                    let _ = uia2.SetConnectionTimeout(DEFAULT_UIA_CONNECTION_TIMEOUT_MS);
                    let _ = uia2.SetTransactionTimeout(DEFAULT_UIA_TRANSACTION_TIMEOUT_MS);
                    uia2.cast::<IUIAutomation>().ok()
                }
                Err(_) => CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER).ok(),
            };

            let cache_req: Option<IUIAutomationCacheRequest> =
                automation.as_ref().and_then(|u| build_snapshot_cache_request(u).ok());

            let mut ref_cache: HashMap<String, IUIAutomationElement> = HashMap::new();

            while let Ok(job) = rx.recv() {
                match job {
                    UiaJob::Shutdown => break,
                    UiaJob::Snapshot {
                        hwnd,
                        max_nodes,
                        max_depth,
                        deadline_ms,
                        reply,
                    } => {
                        let res = match &automation {
                            Some(uia) => capture_snapshot(
                                uia,
                                cache_req.as_ref(),
                                hwnd,
                                max_nodes,
                                max_depth,
                                deadline_ms,
                                &mut ref_cache,
                            ),
                            None => Err("UIAutomation8 MTA COM 初始化失败".into()),
                        };
                        let _ = reply.send(res);
                    }
                    UiaJob::Act {
                        ref_id,
                        action,
                        value,
                        scroll_dir,
                        reply,
                    } => {
                        let res = execute_uia_action(
                            &ref_cache,
                            &ref_id,
                            &action,
                            value.as_deref(),
                            scroll_dir.as_deref(),
                        );
                        let _ = reply.send(res);
                    }
                }
            }
            ref_cache.clear();
            drop(cache_req);
            drop(automation);
            CoUninitialize();
        })
        .expect("failed to spawn UIA MTA thread");
    tx
}

unsafe fn build_snapshot_cache_request(
    uia: &IUIAutomation,
) -> windows::core::Result<IUIAutomationCacheRequest> {
    let req = uia.CreateCacheRequest()?;
    // Read-only lightweight snapshot mode: zero live COM proxy references held for cached attributes
    req.SetAutomationElementMode(AutomationElementMode_None)?;
    for prop in [
        UIA_ControlTypePropertyId,
        UIA_NamePropertyId,
        UIA_AutomationIdPropertyId,
        UIA_ClassNamePropertyId,
        UIA_IsEnabledPropertyId,
        UIA_HasKeyboardFocusPropertyId,
        UIA_IsOffscreenPropertyId,
        UIA_BoundingRectanglePropertyId,
        UIA_IsPasswordPropertyId,
        UIA_ValueValuePropertyId,
        UIA_IsInvokePatternAvailablePropertyId,
        UIA_IsValuePatternAvailablePropertyId,
        UIA_IsTogglePatternAvailablePropertyId,
        UIA_IsSelectionItemPatternAvailablePropertyId,
        UIA_IsScrollPatternAvailablePropertyId,
    ] {
        req.AddProperty(prop)?;
    }
    Ok(req)
}

fn control_type_name(id: i32) -> &'static str {
    match id {
        50000 => "Button",
        50001 => "Calendar",
        50002 => "CheckBox",
        50003 => "ComboBox",
        50004 => "Edit",
        50005 => "Hyperlink",
        50006 => "Image",
        50007 => "ListItem",
        50008 => "List",
        50009 => "Menu",
        50010 => "MenuBar",
        50011 => "MenuItem",
        50012 => "ProgressBar",
        50013 => "RadioButton",
        50014 => "ScrollBar",
        50015 => "Slider",
        50016 => "Spinner",
        50017 => "StatusBar",
        50018 => "Tab",
        50019 => "TabItem",
        50020 => "Text",
        50021 => "ToolBar",
        50022 => "ToolTip",
        50023 => "Tree",
        50024 => "TreeItem",
        50025 => "Custom",
        50026 => "Group",
        50027 => "Thumb",
        50028 => "DataGrid",
        50029 => "DataItem",
        50030 => "Document",
        50031 => "SplitButton",
        50032 => "Window",
        50033 => "Pane",
        50034 => "Header",
        50035 => "HeaderItem",
        50036 => "Table",
        50037 => "TitleBar",
        50038 => "Separator",
        _ => "Control",
    }
}

unsafe fn cached_bool_prop(el: &IUIAutomationElement, prop_id: windows::Win32::UI::Accessibility::UIA_PROPERTY_ID) -> bool {
    el.GetCachedPropertyValue(prop_id)
        .ok()
        .and_then(|v| bool::try_from(&v).ok())
        .unwrap_or(false)
}

unsafe fn cached_string_prop(el: &IUIAutomationElement, prop_id: windows::Win32::UI::Accessibility::UIA_PROPERTY_ID) -> Option<String> {
    el.GetCachedPropertyValue(prop_id)
        .ok()
        .and_then(|v| BSTR::try_from(&v).ok())
        .map(|b| b.to_string())
        .filter(|s| !s.is_empty())
}

/// Inspects an element via a single-roundtrip `BuildUpdatedCache(cache_req)` snapshot.
/// Returns `(dto, is_offscreen)`. Never exposes plaintext values of `IsPassword` fields.
unsafe fn inspect_element_cached(
    el: &IUIAutomationElement,
    cache_req: Option<&IUIAutomationCacheRequest>,
    ref_id: String,
    depth: usize,
) -> (UiaElementDto, bool) {
    if let Some(req) = cache_req {
        if let Ok(cached) = el.BuildUpdatedCache(req) {
            let is_offscreen = cached
                .CachedIsOffscreen()
                .map(|b| b.as_bool())
                .unwrap_or(false);
            let ct = cached.CachedControlType().map(|c| c.0).unwrap_or(0);
            let role = control_type_name(ct).to_string();
            let name = cached.CachedName().map(|b| b.to_string()).unwrap_or_default();
            let automation_id = cached
                .CachedAutomationId()
                .map(|b| b.to_string())
                .unwrap_or_default();
            let class_name = cached
                .CachedClassName()
                .map(|b| b.to_string())
                .unwrap_or_default();
            let enabled = cached.CachedIsEnabled().map(|b| b.as_bool()).unwrap_or(true);
            let focused = cached
                .CachedHasKeyboardFocus()
                .map(|b| b.as_bool())
                .unwrap_or(false);
            let is_password = cached
                .CachedIsPassword()
                .map(|b| b.as_bool())
                .unwrap_or(false);
            let rect = cached
                .CachedBoundingRectangle()
                .map(|r| RectI {
                    x: r.left,
                    y: r.top,
                    w: (r.right - r.left).max(0),
                    h: (r.bottom - r.top).max(0),
                })
                .unwrap_or(RectI { x: 0, y: 0, w: 0, h: 0 });

            let mut patterns = Vec::new();
            let mut value = None;
            if cached_bool_prop(&cached, UIA_IsInvokePatternAvailablePropertyId) {
                patterns.push("Invoke".into());
            }
            if cached_bool_prop(&cached, UIA_IsValuePatternAvailablePropertyId) {
                patterns.push("Value".into());
                if is_password {
                    value = Some("[REDACTED_PASSWORD]".into());
                } else if let Some(s) = cached_string_prop(&cached, UIA_ValueValuePropertyId) {
                    let clipped = if s.chars().count() > 160 {
                        format!("{}…", s.chars().take(160).collect::<String>())
                    } else {
                        s
                    };
                    value = Some(clipped);
                }
            }
            if cached_bool_prop(&cached, UIA_IsTogglePatternAvailablePropertyId) {
                patterns.push("Toggle".into());
            }
            if cached_bool_prop(&cached, UIA_IsSelectionItemPatternAvailablePropertyId) {
                patterns.push("SelectionItem".into());
            }
            if cached_bool_prop(&cached, UIA_IsScrollPatternAvailablePropertyId) {
                patterns.push("Scroll".into());
            }

            return (
                UiaElementDto {
                    ref_id,
                    role,
                    name,
                    automation_id,
                    class_name,
                    rect,
                    enabled,
                    focused,
                    patterns,
                    value,
                    depth,
                },
                is_offscreen,
            );
        }
    }

    // Fallback path if CacheRequest failed to construct
    let is_offscreen = el.CurrentIsOffscreen().map(|b| b.as_bool()).unwrap_or(false);
    let ct = el.CurrentControlType().map(|c| c.0).unwrap_or(0);
    let role = control_type_name(ct).to_string();
    let name = el.CurrentName().map(|b| b.to_string()).unwrap_or_default();
    let automation_id = el.CurrentAutomationId().map(|b| b.to_string()).unwrap_or_default();
    let class_name = el.CurrentClassName().map(|b| b.to_string()).unwrap_or_default();
    let enabled = el.CurrentIsEnabled().map(|b| b.as_bool()).unwrap_or(true);
    let focused = el.CurrentHasKeyboardFocus().map(|b| b.as_bool()).unwrap_or(false);
    let is_password = el.CurrentIsPassword().map(|b| b.as_bool()).unwrap_or(false);
    let rect = el
        .CurrentBoundingRectangle()
        .map(|r| RectI {
            x: r.left,
            y: r.top,
            w: (r.right - r.left).max(0),
            h: (r.bottom - r.top).max(0),
        })
        .unwrap_or(RectI { x: 0, y: 0, w: 0, h: 0 });
    let mut patterns = Vec::new();
    let mut value = None;
    if el.GetCurrentPattern(UIA_InvokePatternId).is_ok() {
        patterns.push("Invoke".into());
    }
    if let Ok(unk) = el.GetCurrentPattern(UIA_ValuePatternId) {
        patterns.push("Value".into());
        if is_password {
            value = Some("[REDACTED_PASSWORD]".into());
        } else if let Ok(vp) = unk.cast::<IUIAutomationValuePattern>() {
            if let Ok(val) = vp.CurrentValue() {
                let s = val.to_string();
                value = Some(if s.chars().count() > 160 {
                    format!("{}…", s.chars().take(160).collect::<String>())
                } else {
                    s
                });
            }
        }
    }
    if el.GetCurrentPattern(UIA_TogglePatternId).is_ok() {
        patterns.push("Toggle".into());
    }
    if el.GetCurrentPattern(UIA_SelectionItemPatternId).is_ok() {
        patterns.push("SelectionItem".into());
    }
    if el.GetCurrentPattern(UIA_ScrollPatternId).is_ok() {
        patterns.push("Scroll".into());
    }
    (
        UiaElementDto {
            ref_id,
            role,
            name,
            automation_id,
            class_name,
            rect,
            enabled,
            focused,
            patterns,
            value,
            depth,
        },
        is_offscreen,
    )
}

unsafe fn capture_snapshot(
    uia: &IUIAutomation,
    cache_req: Option<&IUIAutomationCacheRequest>,
    hwnd: isize,
    max_nodes: usize,
    max_depth: usize,
    deadline_ms: u64,
    cache: &mut HashMap<String, IUIAutomationElement>,
) -> Result<UiaSnapshotDto, String> {
    let start = Instant::now();
    let deadline = Duration::from_millis(deadline_ms.max(200));
    let max_visited = (max_nodes * 4).max(100);

    cache.clear();
    let root = uia
        .ElementFromHandle(hwnd_from_isize(hwnd))
        .map_err(|e| format!("无法获取窗口 UIA 根节点: {}", e))?;
    let walker = uia
        .ControlViewWalker()
        .map_err(|e| format!("无法创建 ControlViewWalker: {}", e))?;

    let mut queue: VecDeque<(IUIAutomationElement, usize)> = VecDeque::new();
    queue.push_back((root, 0));

    let mut elements = Vec::new();
    let mut lines = Vec::new();
    let mut focused_element: Option<UiaElementDto> = None;
    let mut next_idx = 1usize;
    let mut visited = 0usize;
    let mut truncated = false;

    while let Some((el, depth)) = queue.pop_front() {
        if elements.len() >= max_nodes || visited >= max_visited || start.elapsed() >= deadline {
            truncated = true;
            break;
        }
        visited += 1;

        let ref_id = format!("e{}", next_idx);
        let (dto, is_offscreen) = inspect_element_cached(&el, cache_req, ref_id.clone(), depth);
        if depth > 0 && is_offscreen {
            continue;
        }

        let keep = depth == 0
            || !dto.patterns.is_empty()
            || !dto.name.trim().is_empty()
            || dto.focused;

        if keep {
            next_idx += 1;
            let indent = "  ".repeat(depth.min(8));
            let pats = if dto.patterns.is_empty() {
                String::new()
            } else {
                format!(" [{}]", dto.patterns.join(","))
            };
            let focus_tag = if dto.focused { " *FOCUSED*" } else { "" };
            lines.push(format!(
                "{}[{}] {} \"{}\"{}{} ({},{},{}x{})",
                indent,
                dto.ref_id,
                dto.role,
                dto.name.replace('\n', " "),
                pats,
                focus_tag,
                dto.rect.x,
                dto.rect.y,
                dto.rect.w,
                dto.rect.h
            ));
            if dto.focused {
                focused_element = Some(dto.clone());
            }
            cache.insert(ref_id, el.clone());
            elements.push(dto);
        }

        if depth < max_depth && start.elapsed() < deadline {
            if let Ok(mut child) = walker.GetFirstChildElement(&el) {
                loop {
                    if queue.len() + elements.len() >= max_nodes * 2 || start.elapsed() >= deadline {
                        truncated = true;
                        break;
                    }
                    let next_sibling = walker.GetNextSiblingElement(&child);
                    queue.push_back((child, depth + 1));
                    match next_sibling {
                        Ok(sib) => child = sib,
                        Err(_) => break,
                    }
                }
            }
        }
    }

    Ok(UiaSnapshotDto {
        hwnd,
        focused_element,
        elements,
        tree_text: lines.join("\n"),
        truncated,
        elapsed_ms: start.elapsed().as_millis() as u64,
        apartment_model: "MTA_COINIT_MULTITHREADED".into(),
    })
}

unsafe fn execute_uia_action(
    cache: &HashMap<String, IUIAutomationElement>,
    ref_id: &str,
    action: &str,
    value: Option<&str>,
    scroll_dir: Option<&str>,
) -> Result<String, String> {
    let el = cache
        .get(ref_id)
        .ok_or_else(|| format!("元素句柄 {} 不存在或已随新快照失效，请重新 desktop_observe", ref_id))?;

    match action {
        "invoke" => {
            let pat = el
                .GetCurrentPattern(UIA_InvokePatternId)
                .map_err(|_| format!("元素 {} 不支持 InvokePattern", ref_id))?
                .cast::<IUIAutomationInvokePattern>()
                .map_err(|e| format!("Cast InvokePattern 失败: {}", e))?;
            pat.Invoke()
                .map_err(|e| format!("UIA Invoke 失败: {}", e))?;
            Ok("tier0_uia_invoke".into())
        }
        "set_value" => {
            let txt = value.ok_or("set_value 缺少 value")?;
            let pat = el
                .GetCurrentPattern(UIA_ValuePatternId)
                .map_err(|_| format!("元素 {} 不支持 ValuePattern", ref_id))?
                .cast::<IUIAutomationValuePattern>()
                .map_err(|e| format!("Cast ValuePattern 失败: {}", e))?;
            pat.SetValue(&BSTR::from(txt))
                .map_err(|e| format!("UIA SetValue 失败: {}", e))?;
            Ok("tier0_uia_set_value".into())
        }
        "toggle" => {
            let pat = el
                .GetCurrentPattern(UIA_TogglePatternId)
                .map_err(|_| format!("元素 {} 不支持 TogglePattern", ref_id))?
                .cast::<IUIAutomationTogglePattern>()
                .map_err(|e| format!("Cast TogglePattern 失败: {}", e))?;
            pat.Toggle()
                .map_err(|e| format!("UIA Toggle 失败: {}", e))?;
            Ok("tier0_uia_toggle".into())
        }
        "select" => {
            let pat = el
                .GetCurrentPattern(UIA_SelectionItemPatternId)
                .map_err(|_| format!("元素 {} 不支持 SelectionItemPattern", ref_id))?
                .cast::<IUIAutomationSelectionItemPattern>()
                .map_err(|e| format!("Cast SelectionItemPattern 失败: {}", e))?;
            pat.Select()
                .map_err(|e| format!("UIA Select 失败: {}", e))?;
            Ok("tier0_uia_select".into())
        }
        "scroll" => {
            let pat = el
                .GetCurrentPattern(UIA_ScrollPatternId)
                .map_err(|_| format!("元素 {} 不支持 ScrollPattern", ref_id))?
                .cast::<IUIAutomationScrollPattern>()
                .map_err(|e| format!("Cast ScrollPattern 失败: {}", e))?;
            let (h, v) = match scroll_dir.unwrap_or("down").to_lowercase().as_str() {
                "up" => (ScrollAmount_NoAmount, ScrollAmount_SmallDecrement),
                "page_up" => (ScrollAmount_NoAmount, ScrollAmount_LargeDecrement),
                "down" => (ScrollAmount_NoAmount, ScrollAmount_SmallIncrement),
                "page_down" => (ScrollAmount_NoAmount, ScrollAmount_LargeIncrement),
                "left" => (ScrollAmount_SmallDecrement, ScrollAmount_NoAmount),
                "right" => (ScrollAmount_SmallIncrement, ScrollAmount_NoAmount),
                other => return Err(format!("不支持的滚动方向: {}", other)),
            };
            pat.Scroll(h, v)
                .map_err(|e| format!("UIA Scroll 失败: {}", e))?;
            Ok("tier0_uia_scroll".into())
        }
        other => Err(format!("不支持的 UIA 动作: {}", other)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn uia_mta_worker_initializes_uia8_and_recovers_from_wedged_channel_timeout() {
        // Construct a worker with a short 250ms hard timeout and swap in a simulated wedged receiver
        let worker = UiaMtaWorker::spawn_with_timeout(250);
        let (hung_tx, _hung_rx_never_reads) = mpsc::channel::<UiaJob>();
        {
            let mut g = worker.tx.lock().unwrap();
            *g = hung_tx;
        }
        let t0 = Instant::now();
        let err = worker.snapshot(0, 10, 2).unwrap_err();
        assert!(err.contains("UIA_TIMEOUT"), "Expected UIA_TIMEOUT, got: {}", err);
        assert!(t0.elapsed() < Duration::from_millis(1200), "Timeout took too long: {:?}", t0.elapsed());

        // After timeout, worker MUST have respawned a live MTA thread that responds quickly (not wedged!)
        let t1 = Instant::now();
        let res = worker.act("e_nonexistent".into(), "invoke".into(), None, None).unwrap_err();
        assert!(res.contains("不存在"), "Expected live respawned MTA worker reply, got: {}", res);
        assert!(t1.elapsed() < Duration::from_millis(500));
        worker.shutdown();
    }
}
