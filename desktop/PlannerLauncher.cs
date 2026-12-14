using System;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

[assembly: System.Reflection.AssemblyVersion("0.1.1.0")]
[assembly: System.Reflection.AssemblyInformationalVersion("v0.1.1")]
internal static class PlannerLauncher
{
    [STAThread]
    private static void Main()
    {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        using (var window = new PlannerWindow(AppDomain.CurrentDomain.BaseDirectory))
            Application.Run(window);
    }
}

internal sealed class SplashPanel : Panel
{
    private readonly Timer animationTimer;
    private readonly Image emblemImage;
    private float progressPhase;
    private string statusText = "正在启动本地计算引擎…";
    private bool isError;

    public Button RetryButton { get; private set; }
    public Button CloseButton { get; private set; }
    public event EventHandler DragRequested;

    public SplashPanel(Image emblem)
    {
        emblemImage = emblem;
        Dock = DockStyle.Fill;
        DoubleBuffered = true;
        SetStyle(ControlStyles.AllPaintingInWmPaint | ControlStyles.UserPaint | ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw, true);

        CloseButton = new Button
        {
            Text = "✕",
            Size = new Size(44, 38),
            FlatStyle = FlatStyle.Flat,
            BackColor = Color.Transparent,
            ForeColor = Color.FromArgb(228, 239, 255),
            Font = new Font("Segoe UI", 10F, FontStyle.Regular),
            Anchor = AnchorStyles.Top | AnchorStyles.Right,
            Cursor = Cursors.Hand
        };
        CloseButton.FlatAppearance.BorderSize = 0;
        CloseButton.FlatAppearance.MouseOverBackColor = Color.FromArgb(204, 48, 60);
        Controls.Add(CloseButton);

        RetryButton = new Button
        {
            Text = "重试启动",
            Visible = false,
            Size = new Size(124, 36),
            FlatStyle = FlatStyle.Flat,
            BackColor = Color.FromArgb(242, 206, 108),
            ForeColor = Color.FromArgb(41, 28, 5),
            Font = new Font("Microsoft YaHei UI", 10F, FontStyle.Bold),
            Cursor = Cursors.Hand
        };
        RetryButton.FlatAppearance.BorderColor = Color.FromArgb(199, 144, 28);
        RetryButton.FlatAppearance.BorderSize = 1;
        Controls.Add(RetryButton);

        MouseDown += delegate (object sender, MouseEventArgs e)
        {
            if (e.Button == MouseButtons.Left && e.Y <= 48 && DragRequested != null)
                DragRequested(this, EventArgs.Empty);
        };

        animationTimer = new Timer { Interval = 24 };
        animationTimer.Tick += delegate
        {
            progressPhase += 0.028F;
            if (progressPhase > 1.4F)
                progressPhase = -0.4F;
            Invalidate();
        };
        animationTimer.Start();
    }

    public void SetStatus(string text, bool error)
    {
        statusText = text;
        isError = error;
        RetryButton.Visible = error;
        if (error)
            animationTimer.Stop();
        else if (!animationTimer.Enabled)
            animationTimer.Start();
        LayoutControls();
        Invalidate();
    }

    public void StopAnimation()
    {
        animationTimer.Stop();
    }

    protected override void OnResize(EventArgs e)
    {
        base.OnResize(e);
        LayoutControls();
    }

    private void LayoutControls()
    {
        CloseButton.Location = new Point(Math.Max(0, ClientSize.Width - CloseButton.Width), 0);
        int cx = ClientSize.Width / 2;
        int cy = ClientSize.Height / 2;
        RetryButton.Location = new Point(cx - RetryButton.Width / 2, cy + 84);
    }

    protected override void OnPaint(PaintEventArgs e)
    {
        var g = e.Graphics;
        g.SmoothingMode = SmoothingMode.AntiAlias;
        g.InterpolationMode = InterpolationMode.HighQualityBicubic;
        g.TextRenderingHint = System.Drawing.Text.TextRenderingHint.ClearTypeGridFit;

        var rect = ClientRectangle;
        if (rect.Width <= 0 || rect.Height <= 0)
            return;

        // Soft Chaldea light sky-pearl gradient background
        using (var bg = new LinearGradientBrush(rect, Color.FromArgb(230, 240, 252), Color.FromArgb(241, 246, 253), 90F))
            g.FillRectangle(bg, rect);

        // Unified Chaldea deep-blue top header bar
        var topBand = new Rectangle(0, 0, rect.Width, 44);
        using (var bandBrush = new LinearGradientBrush(topBand, Color.FromArgb(16, 43, 89), Color.FromArgb(25, 66, 132), 90F))
            g.FillRectangle(bandBrush, topBand);
        using (var goldLine = new Pen(Color.FromArgb(224, 184, 78), 2F))
            g.DrawLine(goldLine, 0, 44, rect.Width, 44);

        using (var topFont = new Font("Microsoft YaHei UI", 10.5F, FontStyle.Bold))
        using (var topBrush = new SolidBrush(Color.FromArgb(244, 248, 255)))
            g.DrawString("FGO 羁绊规划器", topFont, topBrush, new PointF(18, 12));

        int cx = rect.Width / 2;
        int cy = rect.Height / 2 - 8;

        // Large Dreamfire (梦火) emblem
        if (emblemImage != null)
        {
            var iconRect = new Rectangle(cx - 40, cy - 104, 80, 80);
            g.DrawImage(emblemImage, iconRect);
        }

        // Title
        using (var titleFont = new Font("Microsoft YaHei UI", 18F, FontStyle.Bold))
        using (var titleBrush = new SolidBrush(Color.FromArgb(18, 51, 104)))
        using (var sf = new StringFormat { Alignment = StringAlignment.Center })
        {
            g.DrawString("FGO 羁绊规划器", titleFont, titleBrush, new RectangleF(0, cy - 12, rect.Width, 34), sf);
        }

        // Subtitle / status message
        var statusColor = isError ? Color.FromArgb(168, 36, 52) : Color.FromArgb(93, 114, 143);
        using (var subFont = new Font("Microsoft YaHei UI", 10.5F, FontStyle.Regular))
        using (var subBrush = new SolidBrush(statusColor))
        using (var sf = new StringFormat { Alignment = StringAlignment.Center })
        {
            var textArea = new RectangleF(Math.Max(24, cx - 260), cy + 30, Math.Min(520, rect.Width - 48), 44);
            g.DrawString(statusText, subFont, subBrush, textArea, sf);
        }

        // Smooth animated progress bar when loading
        if (!isError)
        {
            var bar = new Rectangle(cx - 120, cy + 76, 240, 6);
            using (var trackPath = RoundedRect(bar, 3))
            using (var trackBrush = new SolidBrush(Color.FromArgb(212, 226, 245)))
                g.FillPath(trackBrush, trackPath);

            int segWidth = 88;
            int segX = bar.X + (int)(progressPhase * bar.Width);
            int drawLeft = Math.Max(bar.X, segX);
            int drawRight = Math.Min(bar.Right, segX + segWidth);
            if (drawRight > drawLeft)
            {
                var seg = new Rectangle(drawLeft, bar.Y, drawRight - drawLeft, bar.Height);
                using (var segPath = RoundedRect(seg, 3))
                using (var segBrush = new LinearGradientBrush(bar, Color.FromArgb(31, 84, 163), Color.FromArgb(88, 156, 240), 0F))
                    g.FillPath(segBrush, segPath);
            }
        }
    }

    private static GraphicsPath RoundedRect(Rectangle bounds, int radius)
    {
        int d = radius * 2;
        var path = new GraphicsPath();
        path.AddArc(bounds.X, bounds.Y, d, d, 180, 90);
        path.AddArc(bounds.Right - d, bounds.Y, d, d, 270, 90);
        path.AddArc(bounds.Right - d, bounds.Bottom - d, d, d, 0, 90);
        path.AddArc(bounds.X, bounds.Bottom - d, d, d, 90, 90);
        path.CloseFigure();
        return path;
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing)
        {
            animationTimer.Dispose();
            if (emblemImage != null)
                emblemImage.Dispose();
        }
        base.Dispose(disposing);
    }
}

internal sealed class PlannerWindow : Form
{
    private const int WM_NCCALCSIZE = 0x0083;
    private const int WM_NCHITTEST = 0x0084;
    private const int WM_NCLBUTTONDOWN = 0x00A1;
    private const int HTCAPTION = 0x0002;
    private const int HTLEFT = 10;
    private const int HTRIGHT = 11;
    private const int HTTOP = 12;
    private const int HTTOPLEFT = 13;
    private const int HTTOPRIGHT = 14;
    private const int HTBOTTOM = 15;
    private const int HTBOTTOMLEFT = 16;
    private const int HTBOTTOMRIGHT = 17;
    private const int ResizeBorder = 4;
    private const int SM_CXFRAME = 32;
    private const int SM_CYFRAME = 33;
    private const int SM_CXPADDEDBORDER = 92;

    [StructLayout(LayoutKind.Sequential)]
    private struct RECT
    {
        public int Left;
        public int Top;
        public int Right;
        public int Bottom;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct NCCALCSIZE_PARAMS
    {
        public RECT rgrc0;
        public RECT rgrc1;
        public RECT rgrc2;
        public IntPtr lppos;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct MARGINS
    {
        public int cxLeftWidth;
        public int cxRightWidth;
        public int cyTopHeight;
        public int cyBottomHeight;
    }

    [DllImport("user32.dll")]
    private static extern bool ReleaseCapture();

    [DllImport("user32.dll")]
    private static extern IntPtr SendMessage(IntPtr hWnd, int msg, IntPtr wParam, IntPtr lParam);

    [DllImport("user32.dll")]
    private static extern int GetSystemMetrics(int nIndex);

    [DllImport("dwmapi.dll")]
    private static extern int DwmExtendFrameIntoClientArea(IntPtr hWnd, ref MARGINS pMarInset);

    private readonly string directory;
    private readonly WebView2 view;
    private readonly SplashPanel splash;
    private Process server;
    private Uri plannerAddress;

    public PlannerWindow(string directory)
    {
        this.directory = directory;
        Text = "FGO 羁绊规划器";
        Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        FormBorderStyle = FormBorderStyle.Sizable;
        Padding = Padding.Empty;
        AutoScaleMode = AutoScaleMode.Dpi;
        StartPosition = FormStartPosition.CenterScreen;
        var workArea = Screen.PrimaryScreen.WorkingArea;
        MinimumSize = new Size(Math.Min(920, workArea.Width), Math.Min(640, workArea.Height));
        Size = new Size(Math.Min(1380, workArea.Width), Math.Min(920, workArea.Height));
        BackColor = Color.FromArgb(237, 242, 249);

        splash = new SplashPanel(LoadEmblemImage());
        splash.CloseButton.Click += delegate { Close(); };
        splash.DragRequested += delegate { BeginWindowDrag(); };
        splash.RetryButton.Click += async delegate
        {
            splash.SetStatus("正在重新启动本地计算引擎…", false);
            await InitializePlanner();
        };

        view = new WebView2
        {
            Dock = DockStyle.Fill,
            Visible = false,
            DefaultBackgroundColor = Color.FromArgb(237, 242, 249)
        };
        Controls.Add(view);
        Controls.Add(splash);

        HandleCreated += delegate { ExtendDwmShadow(); };
        SizeChanged += delegate { NotifyWindowState(); };
        Shown += async delegate { await InitializePlanner(); };
        FormClosed += delegate
        {
            splash.StopAnimation();
            StopServer();
        };
    }

    private Image LoadEmblemImage()
    {
        try
        {
            var png = Path.Combine(directory, @"planner-ui\src\assets\items\1000.png");
            if (File.Exists(png))
            {
                using (var fs = File.OpenRead(png))
                    return Image.FromStream(fs);
            }
            if (Icon != null)
                return Icon.ToBitmap();
        }
        catch { }
        return null;
    }

    private void ExtendDwmShadow()
    {
        try
        {
            var margins = new MARGINS { cxLeftWidth = 0, cxRightWidth = 0, cyTopHeight = 1, cyBottomHeight = 0 };
            DwmExtendFrameIntoClientArea(Handle, ref margins);
        }
        catch { }
    }

    protected override void WndProc(ref Message m)
    {
        if (m.Msg == WM_NCHITTEST && WindowState == FormWindowState.Normal)
        {
            long coordinates = m.LParam.ToInt64();
            var point = PointToClient(new Point(unchecked((short)coordinates),
                                                unchecked((short)(coordinates >> 16))));
            bool left = point.X < ResizeBorder;
            bool right = point.X >= ClientSize.Width - ResizeBorder;
            int hit = point.Y < ResizeBorder ? (left ? HTTOPLEFT : right ? HTTOPRIGHT : HTTOP)
                : point.Y >= ClientSize.Height - ResizeBorder ? (left ? HTBOTTOMLEFT : right ? HTBOTTOMRIGHT : HTBOTTOM)
                : left ? HTLEFT : right ? HTRIGHT : 0;
            if (hit != 0)
            {
                m.Result = (IntPtr)hit;
                return;
            }
        }
        if (m.Msg == WM_NCCALCSIZE && m.WParam != IntPtr.Zero)
        {
            if (WindowState == FormWindowState.Maximized)
            {
                var p = (NCCALCSIZE_PARAMS)Marshal.PtrToStructure(m.LParam, typeof(NCCALCSIZE_PARAMS));
                int pad = GetSystemMetrics(SM_CXPADDEDBORDER);
                int fx = GetSystemMetrics(SM_CXFRAME) + pad;
                int fy = GetSystemMetrics(SM_CYFRAME) + pad;
                p.rgrc0.Left += fx;
                p.rgrc0.Top += fy;
                p.rgrc0.Right -= fx;
                p.rgrc0.Bottom -= fy;
                Marshal.StructureToPtr(p, m.LParam, false);
            }
            m.Result = IntPtr.Zero;
            return;
        }
        base.WndProc(ref m);
    }

    private void BeginWindowDrag()
    {
        ReleaseCapture();
        SendMessage(Handle, WM_NCLBUTTONDOWN, (IntPtr)HTCAPTION, IntPtr.Zero);
    }

    private void NotifyWindowState()
    {
        if (view != null && view.CoreWebView2 != null)
        {
            try
            {
                view.CoreWebView2.PostWebMessageAsString(
                    WindowState == FormWindowState.Maximized ? "state:maximized" : "state:normal");
            }
            catch { }
        }
    }

    private async Task InitializePlanner()
    {
        try
        {
            splash.SetStatus("正在检查桌面运行环境…", false);
            CoreWebView2Environment.GetAvailableBrowserVersionString();

            splash.SetStatus("正在启动本地计算引擎…", false);
            plannerAddress = await StartServer();
            if (IsDisposed || Disposing || plannerAddress == null)
                return;

            splash.SetStatus("正在加载规划器界面…", false);
            var environment = await CoreWebView2Environment.CreateAsync(null, Path.Combine(directory, "desktop-profile"));
            if (IsDisposed || Disposing)
                return;
            await view.EnsureCoreWebView2Async(environment);
            if (IsDisposed || Disposing)
                return;

            var core = view.CoreWebView2;
            core.Settings.AreDevToolsEnabled = false;
            core.Settings.AreDefaultContextMenusEnabled = false;
            core.Settings.IsStatusBarEnabled = false;
            core.Settings.IsZoomControlEnabled = false;
            core.Settings.IsPinchZoomEnabled = false;

            core.WebMessageReceived += delegate (object sender, CoreWebView2WebMessageReceivedEventArgs args)
            {
                string command = null;
                try { command = args.TryGetWebMessageAsString(); }
                catch { return; }

                if (command == "window:drag")
                    BeginWindowDrag();
                else if (command != null && command.StartsWith("window:resize:", StringComparison.Ordinal))
                {
                    int hit;
                    if (WindowState == FormWindowState.Normal &&
                        int.TryParse(command.Substring("window:resize:".Length), out hit) &&
                        hit >= HTLEFT && hit <= HTBOTTOMRIGHT)
                    {
                        BeginInvoke((Action)delegate {
                            if (WindowState != FormWindowState.Normal || (Control.MouseButtons & MouseButtons.Left) == 0)
                                return;
                            Point pt = Cursor.Position;
                            ReleaseCapture();
                            SendMessage(Handle, WM_NCLBUTTONDOWN, (IntPtr)hit,
                                (IntPtr)((pt.X & 0xffff) | (pt.Y << 16)));
                        });
                    }
                }
                else if (command == "window:minimize")
                    WindowState = FormWindowState.Minimized;
                else if (command == "window:toggle-maximize")
                    WindowState = (WindowState == FormWindowState.Maximized)
                        ? FormWindowState.Normal
                        : FormWindowState.Maximized;
                else if (command == "window:close")
                    Close();
                else if (command == "window:query-state")
                    NotifyWindowState();
            };

            core.NavigationStarting += delegate (object sender, CoreWebView2NavigationStartingEventArgs args)
            {
                Uri target;
                if (!Uri.TryCreate(args.Uri, UriKind.Absolute, out target) ||
                    target.Scheme != plannerAddress.Scheme || target.Host != plannerAddress.Host ||
                    target.Port != plannerAddress.Port)
                    args.Cancel = true;
            };
            core.NewWindowRequested += delegate (object sender, CoreWebView2NewWindowRequestedEventArgs args)
            {
                args.Handled = true;
            };
            core.NavigationCompleted += delegate (object sender, CoreWebView2NavigationCompletedEventArgs args)
            {
                if (args.IsSuccess)
                {
                    splash.StopAnimation();
                    splash.Visible = false;
                    view.Visible = true;
                    view.BringToFront();
                    NotifyWindowState();
                }
                else
                {
                    splash.SetStatus("无法加载规划器界面，请点击重试。", true);
                }
            };
            core.Navigate(plannerAddress.AbsoluteUri);
        }
        catch (WebView2RuntimeNotFoundException)
        {
            ShowStartupError("缺少 Microsoft Edge WebView2 运行时。安装 WebView2 运行时后即可打开桌面窗口。");
        }
        catch (Exception error)
        {
            ShowStartupError(error.Message);
        }
    }

    private async Task<Uri> StartServer()
    {
        StopServer();
        var python = Path.Combine(directory, @"runtime\python.exe");
        var readyFile = Path.Combine(Path.GetTempPath(), "fgo-planner-" + Guid.NewGuid().ToString("N") + ".port");
        try
        {
            server = Process.Start(new ProcessStartInfo(python,
                "-E -s -B -X utf8 backend/bond_planner.py --port 0 --ready-file \"" + readyFile + "\"")
            {
                WorkingDirectory = directory,
                UseShellExecute = false,
                CreateNoWindow = true
            });
            var timer = Stopwatch.StartNew();
            while (!IsDisposed && !Disposing && server != null && !server.HasExited)
            {
                int port;
                if (File.Exists(readyFile) && Int32.TryParse(File.ReadAllText(readyFile), out port) &&
                    port > 0 && port <= 65535)
                    return new Uri("http://127.0.0.1:" + port + "/");
                if (timer.Elapsed.TotalSeconds >= 20)
                    break;
                await Task.Delay(100);
            }
            if (IsDisposed || Disposing)
                return null;
            throw new InvalidOperationException("规划器后端启动失败。可用 Start-Planner.cmd 查看启动日志。");
        }
        finally
        {
            try { File.Delete(readyFile); }
            catch (IOException) { }
        }
    }

    private void ShowStartupError(string message)
    {
        StopServer();
        if (!IsDisposed && !Disposing)
            splash.SetStatus(message, true);
    }

    private void StopServer()
    {
        var process = server;
        server = null;
        if (process == null)
            return;
        using (process)
        {
            try { if (!process.HasExited) process.Kill(); }
            catch (InvalidOperationException) { }
        }
    }
}
