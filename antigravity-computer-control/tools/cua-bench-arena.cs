using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Windows.Forms;
using System.Web.Script.Serialization;

internal sealed class TelemetryArena : Form {
    private readonly string logPath;
    private readonly Stopwatch sw = Stopwatch.StartNew();
    private readonly Panel canvas;
    private readonly TextBox inputBox;
    private readonly CheckBox flagBox;
    private readonly Button triggerBtn;
    private readonly Button deleteBtn;
    private readonly Button clearBtn;
    private readonly Label statusLabel;

    private readonly List<List<Point>> strokes = new List<List<Point>>();
    private List<Point> activeStroke = null;
    private readonly List<object> mouseEvents = new List<object>();
    private readonly List<object> wheelEvents = new List<object>();
    private readonly List<object> keyEvents = new List<object>();
    private readonly List<long> clickDwellsMs = new List<long>();
    private long lastDownMs = -1;
    private int mouseDownCount = 0;
    private int mouseUpCount = 0;
    private int triggerCount = 0;
    private int deleteCount = 0;
    private int strokeId = 0;

    internal TelemetryArena(string outPath) {
        logPath = outPath;
        Text = "CUA Live Benchmark Arena";
        Size = new Size(920, 680);
        StartPosition = FormStartPosition.Manual;
        Location = new Point(160, 90);
        BackColor = Color.FromArgb(18, 24, 38);
        ForeColor = Color.White;
        FormBorderStyle = FormBorderStyle.FixedSingle;
        MaximizeBox = false;
        DoubleBuffered = true;

        var title = new Label {
            Text = "Antigravity Computer Control — Live Kinematics, OU Noise & UIA Telemetry Arena",
            Font = new Font("Segoe UI", 11f, FontStyle.Bold),
            ForeColor = Color.FromArgb(56, 189, 248),
            Location = new Point(16, 12),
            Size = new Size(880, 26)
        };
        Controls.Add(title);

        canvas = new DoubleBufferedPanel {
            Name = "TrajectoryCanvas",
            AccessibleName = "TrajectoryCanvas",
            Location = new Point(16, 46),
            Size = new Size(640, 420),
            BackColor = Color.FromArgb(11, 16, 28),
            BorderStyle = BorderStyle.FixedSingle
        };
        canvas.Paint += OnCanvasPaint;
        canvas.MouseDown += OnCanvasMouseDown;
        canvas.MouseMove += OnCanvasMouseMove;
        canvas.MouseUp += OnCanvasMouseUp;
        canvas.MouseWheel += OnCanvasMouseWheel;
        Controls.Add(canvas);

        // Right control panel for Tier 0 UIA + Tier C + Cadence Typing tests
        int rx = 674;
        var lblIn = new Label { Text = "Typing & Value Input:", Location = new Point(rx, 46), Size = new Size(220, 20), ForeColor = Color.LightGray };
        inputBox = new TextBox {
            Name = "BenchInput",
            AccessibleName = "BenchInput",
            Location = new Point(rx, 70),
            Size = new Size(216, 28),
            Font = new Font("Consolas", 10f),
            Text = "INIT"
        };
        inputBox.KeyPress += (s, e) => {
            keyEvents.Add(new { t_ms = sw.ElapsedMilliseconds, ch = e.KeyChar.ToString() });
            FlushTelemetry();
        };

        flagBox = new CheckBox {
            Name = "EnableFlag",
            AccessibleName = "EnableFlag",
            Text = "Enable Benchmark Flag",
            Location = new Point(rx, 110),
            Size = new Size(216, 26),
            ForeColor = Color.White
        };

        triggerBtn = new Button {
            Name = "TriggerAction",
            AccessibleName = "TriggerAction",
            Text = "Trigger Action",
            Location = new Point(rx, 146),
            Size = new Size(216, 36),
            BackColor = Color.FromArgb(30, 64, 175),
            ForeColor = Color.White,
            FlatStyle = FlatStyle.Flat
        };
        triggerBtn.Click += (s, e) => {
            triggerCount++;
            UpdateStatus("TRIGGERED:" + triggerCount + ":" + inputBox.Text + ":" + flagBox.Checked);
            FlushTelemetry();
        };

        deleteBtn = new Button {
            Name = "DeletePermanentlyBtn",
            AccessibleName = "Delete Permanently",
            Text = "Delete Permanently",
            Location = new Point(rx, 194),
            Size = new Size(216, 36),
            BackColor = Color.FromArgb(153, 27, 27),
            ForeColor = Color.White,
            FlatStyle = FlatStyle.Flat
        };
        deleteBtn.Click += (s, e) => {
            deleteCount++;
            UpdateStatus("DELETED_APPROVED:" + deleteCount);
            FlushTelemetry();
        };

        clearBtn = new Button {
            Name = "ResetTelemetry",
            AccessibleName = "ResetTelemetry",
            Text = "Reset Telemetry",
            Location = new Point(rx, 242),
            Size = new Size(216, 32),
            BackColor = Color.FromArgb(51, 65, 85),
            ForeColor = Color.White,
            FlatStyle = FlatStyle.Flat
        };
        clearBtn.Click += (s, e) => {
            strokes.Clear();
            mouseEvents.Clear();
            wheelEvents.Clear();
            keyEvents.Clear();
            clickDwellsMs.Clear();
            mouseDownCount = 0;
            mouseUpCount = 0;
            strokeId = 0;
            canvas.Invalidate();
            UpdateStatus("RESET_OK");
            FlushTelemetry();
        };

        // Tiny target labels for dsh-compound-eye seam-avoidance verification
        var microTag = new Label {
            Name = "MicroSeamTarget",
            AccessibleName = "MicroSeamTarget",
            Text = "CE-1TO1-TAG:97.2%",
            Font = new Font("Consolas", 8f),
            ForeColor = Color.FromArgb(167, 139, 250),
            Location = new Point(rx, 290),
            Size = new Size(216, 20)
        };

        statusLabel = new Label {
            Name = "BenchStatus",
            AccessibleName = "BenchStatus",
            Text = "READY",
            Font = new Font("Consolas", 9.5f),
            ForeColor = Color.FromArgb(52, 211, 153),
            Location = new Point(16, 480),
            Size = new Size(874, 140),
            BackColor = Color.FromArgb(15, 23, 42),
            BorderStyle = BorderStyle.FixedSingle,
            Padding = new Padding(8)
        };

        Controls.AddRange(new Control[] { lblIn, inputBox, flagBox, triggerBtn, deleteBtn, clearBtn, microTag, statusLabel });
        Shown += (s, e) => { FlushTelemetry(); };
        FormClosed += (s, e) => { FlushTelemetry(); };
    }

    private void UpdateStatus(string msg) {
        statusLabel.Text = string.Format(
            "{0}\r\nmouseDown={1} mouseUp={2} strokes={3} mouseSamples={4} wheelEvents={5} keyEvents={6} trigger={7} delete={8}",
            msg, mouseDownCount, mouseUpCount, strokes.Count, mouseEvents.Count, wheelEvents.Count, keyEvents.Count, triggerCount, deleteCount
        );
    }

    private void OnCanvasMouseDown(object sender, MouseEventArgs e) {
        canvas.Focus();
        mouseDownCount++;
        lastDownMs = sw.ElapsedMilliseconds;
        strokeId++;
        activeStroke = new List<Point> { e.Location };
        strokes.Add(activeStroke);
        mouseEvents.Add(new { t_ms = lastDownMs, type = "down", button = e.Button.ToString().ToLower(), x = e.X, y = e.Y, stroke = strokeId });
        canvas.Invalidate();
        UpdateStatus("MOUSE_DOWN @" + e.X + "," + e.Y);
        FlushTelemetry();
    }

    private void OnCanvasMouseMove(object sender, MouseEventArgs e) {
        long t = sw.ElapsedMilliseconds;
        bool pressed = (e.Button & MouseButtons.Left) != 0;
        if (pressed && activeStroke != null) {
            activeStroke.Add(e.Location);
            canvas.Invalidate();
        }
        mouseEvents.Add(new { t_ms = t, type = "move", pressed = pressed, x = e.X, y = e.Y, stroke = pressed ? strokeId : 0 });
    }

    private void OnCanvasMouseUp(object sender, MouseEventArgs e) {
        long t = sw.ElapsedMilliseconds;
        mouseUpCount++;
        if (lastDownMs >= 0) {
            clickDwellsMs.Add(t - lastDownMs);
            lastDownMs = -1;
        }
        if (activeStroke != null) {
            activeStroke.Add(e.Location);
            activeStroke = null;
        }
        mouseEvents.Add(new { t_ms = t, type = "up", button = e.Button.ToString().ToLower(), x = e.X, y = e.Y, stroke = strokeId });
        canvas.Invalidate();
        UpdateStatus("MOUSE_UP @" + e.X + "," + e.Y);
        FlushTelemetry();
    }

    private void OnCanvasMouseWheel(object sender, MouseEventArgs e) {
        long t = sw.ElapsedMilliseconds;
        wheelEvents.Add(new { t_ms = t, delta = e.Delta, x = e.X, y = e.Y });
        UpdateStatus("WHEEL delta=" + e.Delta);
        FlushTelemetry();
    }

    private void OnCanvasPaint(object sender, PaintEventArgs e) {
        var g = e.Graphics;
        g.SmoothingMode = SmoothingMode.AntiAlias;
        using (var gridPen = new Pen(Color.FromArgb(26, 38, 60), 1f)) {
            for (int x = 0; x < canvas.Width; x += 40) g.DrawLine(gridPen, x, 0, x, canvas.Height);
            for (int y = 0; y < canvas.Height; y += 40) g.DrawLine(gridPen, 0, y, canvas.Width, y);
        }
        // Reference horizontal guide lines for visual inspection of strokes
        using (var guidePen = new Pen(Color.FromArgb(60, 148, 163, 184), 1f) { DashStyle = DashStyle.Dash }) {
            g.DrawLine(guidePen, 60, 80, 580, 80);
            g.DrawLine(guidePen, 60, 160, 580, 160);
            g.DrawLine(guidePen, 60, 240, 580, 240);
            g.DrawLine(guidePen, 60, 320, 580, 320);
        }
        Color[] palette = {
            Color.FromArgb(56, 189, 248),
            Color.FromArgb(52, 211, 153),
            Color.FromArgb(167, 139, 250),
            Color.FromArgb(251, 191, 36),
            Color.FromArgb(244, 114, 182),
            Color.FromArgb(248, 113, 113)
        };
        for (int i = 0; i < strokes.Count; i++) {
            var pts = strokes[i];
            if (pts.Count < 2) continue;
            using (var pen = new Pen(palette[i % palette.Length], 2.5f)) {
                g.DrawLines(pen, pts.ToArray());
            }
            using (var bStart = new SolidBrush(Color.LimeGreen))
            using (var bEnd = new SolidBrush(Color.OrangeRed)) {
                g.FillEllipse(bStart, pts[0].X - 4, pts[0].Y - 4, 8, 8);
                var last = pts[pts.Count - 1];
                g.FillEllipse(bEnd, last.X - 4, last.Y - 4, 8, 8);
            }
        }
    }

    private void FlushTelemetry() {
        try {
            Point canvasScreen = canvas.PointToScreen(Point.Empty);
            var payload = new {
                hwnd = (long)Handle,
                pid = Process.GetCurrentProcess().Id,
                windowRect = new { x = Left, y = Top, w = Width, h = Height },
                canvasScreenOrigin = new { x = canvasScreen.X, y = canvasScreen.Y, w = canvas.Width, h = canvas.Height },
                inputBoxText = inputBox.Text,
                flagChecked = flagBox.Checked,
                triggerCount = triggerCount,
                deleteCount = deleteCount,
                mouseDownCount = mouseDownCount,
                mouseUpCount = mouseUpCount,
                strokeCount = strokes.Count,
                clickDwellsMs = clickDwellsMs,
                mouseEvents = mouseEvents,
                wheelEvents = wheelEvents,
                keyEvents = keyEvents
            };
            var js = new JavaScriptSerializer { MaxJsonLength = 16 * 1024 * 1024 };
            string tmp = logPath + ".tmp";
            File.WriteAllText(tmp, js.Serialize(payload), Encoding.UTF8);
            if (File.Exists(logPath)) File.Delete(logPath);
            File.Move(tmp, logPath);
        } catch {}
    }

    [DllImport("user32.dll")]
    private static extern bool SetProcessDPIAware();

    [STAThread]
    private static void Main(string[] args) {
        try { SetProcessDPIAware(); } catch {}
        string outPath = args.Length > 0 ? args[0] : Path.Combine(Path.GetTempPath(), "cua-bench-telemetry.json");
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        Application.Run(new TelemetryArena(outPath));
    }
}

internal sealed class DoubleBufferedPanel : Panel {
    internal DoubleBufferedPanel() {
        DoubleBuffered = true;
    }
}
