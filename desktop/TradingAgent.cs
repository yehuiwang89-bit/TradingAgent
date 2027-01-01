using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

[assembly: System.Reflection.AssemblyProduct("TradingAgent")]
sealed class TradingAgent : Form {
    string folder;
    readonly WebView2 view = new WebView2 { Dock = DockStyle.Fill, DefaultBackgroundColor = Color.Black };
    Process server;
    string keyFile, themeFile;
    string saved = "";

    [STAThread]
    static void Main() {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        using (var mutex = new System.Threading.Mutex(false, @"Local\TradingAgent.Desktop.2")) {
            bool acquired;
            try { acquired = mutex.WaitOne(0); } catch (System.Threading.AbandonedMutexException) { acquired = true; }
            if (!acquired) {
                MessageBox.Show("TradingAgent 已打开，请从任务栏切换到看板。","TradingAgent");
                return;
            }
            Application.Run(new TradingAgent());
        }
    }

    TradingAgent() {
        Text = "TradingAgent";
        Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        StartPosition = FormStartPosition.CenterScreen;
        MinimumSize = new Size(780,540);
        var area = Screen.PrimaryScreen.WorkingArea;
        Size = new Size(Math.Min(area.Width-36,1440),Math.Min(area.Height-44,960));
        BackColor = Color.Black;
        Controls.Add(view);
        Shown += Start;
        FormClosed += delegate { if (server != null) { server.StandardInput.Close(); server.Dispose(); } };
    }

    void SaveKey(string key) {
        var bytes = ProtectedData.Protect(Encoding.UTF8.GetBytes(key),null,DataProtectionScope.CurrentUser);
        File.WriteAllBytes(keyFile,bytes);
        saved = key;
    }

    async void WatchServer() {
        try {
            while (!IsDisposed) {
                string line = await server.StandardOutput.ReadLineAsync();
                if (line == null || IsDisposed) return;
                if (line == "restarting") { Close(); return; }
                if (!Regex.IsMatch(line,@"^stage app-[a-zA-Z0-9]{6} [a-zA-Z0-9.+-]+ [a-f0-9]{64}$")) continue;
                var fields = line.Split(' ');
                var stage = Path.Combine(folder,"updates","staging",fields[1]);
                var script = Path.Combine(stage,"apply-update.ps1");
                var args = String.Format("-NoProfile -NonInteractive -ExecutionPolicy Bypass -File \"{0}\" -App \"{1}\" -DataRoot \"{2}\" -NodeId {3} -DesktopPid {4} -Version {5} -Digest {6}",
                    script, Path.Combine(Application.StartupPath,"app"), folder, server.Id,
                    Process.GetCurrentProcess().Id, fields[2], fields[3]);
                var start = new ProcessStartInfo(Path.Combine(Environment.SystemDirectory,@"WindowsPowerShell\v1.0\powershell.exe"),args) {
                    WorkingDirectory=folder, UseShellExecute=false, CreateNoWindow=true
                };
                start.EnvironmentVariables.Remove("PSModulePath");
                try {
                    using (var worker = Process.Start(start)) { }
                } catch (System.ComponentModel.Win32Exception) {
                    File.WriteAllText(Path.Combine(stage,"failed"),"1");
                }
            }
        } catch (IOException) { }
          catch (ObjectDisposedException) { }
    }

    async void Start(object sender, EventArgs args) {
        try {
            var dir = Path.Combine(Application.StartupPath,"app");
            var start = new ProcessStartInfo(Path.Combine(dir,"node.exe"),"main.mjs") {
                WorkingDirectory=dir, UseShellExecute=false, CreateNoWindow=true,
                RedirectStandardOutput=true, RedirectStandardInput=true
            };
            start.EnvironmentVariables.Remove("NODE_OPTIONS");
            start.EnvironmentVariables.Remove("NODE_PATH");
            start.EnvironmentVariables.Remove("DEEPSEEK_API_KEY");
            start.EnvironmentVariables.Remove("TAURIC_API_KEY");
            start.EnvironmentVariables["TRADINGAGENTS_DESKTOP"]="1";
            start.EnvironmentVariables["TRADINGAGENTS_APP_DIR"]=dir;
            start.EnvironmentVariables["TRADINGAGENTS_SHELL_PID"]=Process.GetCurrentProcess().Id.ToString();
            start.EnvironmentVariables["TRADINGAGENTS_SHELL_VERSION"]=typeof(TradingAgent).Assembly.GetName().Version.ToString(3);
            server = Process.Start(start);
            var line = await server.StandardOutput.ReadLineAsync();
            if (IsDisposed) return;
            if (line == null || !Regex.IsMatch(line, @"^\d{1,5} [0-9a-f]{64} [A-Za-z0-9+/=]+$"))
                throw new IOException("本地服务启动失败，请检查安装文件。");
            string origin = "http://127.0.0.1:" + line.Split(' ')[0] + "/";
            string token = line.Split(' ')[1];
            folder = Encoding.UTF8.GetString(Convert.FromBase64String(line.Split(' ')[2]));
            keyFile = Path.Combine(folder,"deepseek.bin");
            themeFile = Path.Combine(folder,"light");
            var colorsFile = Path.Combine(folder,"red-up");
            // A legacy .env is imported just once. Forgetting the DPAPI key must stick.
            var legacy = Path.Combine(folder,".env");
            var imported = Path.Combine(folder,".env-imported");
            if (File.Exists(legacy) && !File.Exists(imported)) {
                if (!File.Exists(keyFile)) {
                    foreach (var entry in File.ReadLines(legacy)) {
                        var match = Regex.Match(entry,@"^\s*(?:export\s+)?DEEPSEEK_API_KEY\s*=\s*['""]?(sk-[a-zA-Z0-9_-]{12,200})['""]?\s*(?:#.*)?$");
                        if (!match.Success) continue;
                        SaveKey(match.Groups[1].Value);
                        break;
                    }
                }
                File.WriteAllText(imported,"");
            }
            if (File.Exists(keyFile)) {
                try {
                    saved = Encoding.UTF8.GetString(ProtectedData.Unprotect(File.ReadAllBytes(keyFile), null, DataProtectionScope.CurrentUser));
                } catch (CryptographicException) {
                    MessageBox.Show("无法解密之前的密钥，请在新建分析时重新填写。",Text);
                }
            }
            server.StandardInput.WriteLine(saved);
            WatchServer();
            var env = await CoreWebView2Environment.CreateAsync(null,Path.Combine(folder,"WebView"));
            await view.EnsureCoreWebView2Async(env);
            var web = view.CoreWebView2;
            web.Settings.IsPasswordAutosaveEnabled = false;
            web.Settings.IsGeneralAutofillEnabled = false;
            web.Settings.AreHostObjectsAllowed = false;
            web.NavigationStarting += (s,e) => { e.Cancel = e.Uri != origin; };
            web.NewWindowRequested += (s,e) => {
                e.Handled = true;
                Uri link;
                if (e.IsUserInitiated && Uri.TryCreate(e.Uri,UriKind.Absolute,out link) && (link.Scheme == "https" || link.Scheme == "http")) {
                    try { Process.Start(new ProcessStartInfo(link.AbsoluteUri) {UseShellExecute=true}); }
                    catch { MessageBox.Show("无法打开系统浏览器。",Text); }
                }
            };
            web.AddWebResourceRequestedFilter(origin+"*",CoreWebView2WebResourceContext.All);
            web.WebResourceRequested += (s,e) => {
                var request = e.Request;
                if (!request.Uri.StartsWith(origin,StringComparison.Ordinal)) return;
                request.Headers.SetHeader("X-Desktop-Token",token);
                if ((request.Uri == origin+"api/tasks" || request.Uri == origin+"api/macro/analysis") && request.Method=="POST" &&
                    request.Headers.Contains("X-Use-Saved-Key") && saved.Length > 0)
                    request.Headers.SetHeader("X-Desktop-Key",saved);
            };
            web.WebMessageReceived += (s,e) => {
                if (e.Source != origin) return;
                string msg = e.TryGetWebMessageAsString();
                try {
                    if (msg == "reports") Process.Start("explorer.exe","\"" + Path.Combine(folder,"reports") + "\"");
                    if (msg == "light") File.WriteAllText(themeFile,"");
                    if (msg == "dark") File.Delete(themeFile);
                    if (msg == "red-up") File.WriteAllText(colorsFile,"");
                    if (msg == "green-up") File.Delete(colorsFile);
                    if (msg == "forget") {
                        File.Delete(keyFile);
                        saved = "";
                        server.StandardInput.WriteLine(saved);
                    }
                    if (Regex.IsMatch(msg,@"^save:sk-[a-zA-Z0-9_-]{12,200}\z")) {
                        SaveKey(msg.Substring(5));
                        server.StandardInput.WriteLine(saved);
                    }
                } catch (Exception) { MessageBox.Show("本机操作失败，请检查文件权限后重试。",Text); }
                if (msg=="ready" || msg=="forget" || msg.StartsWith("save:"))
                    web.PostWebMessageAsString(saved.Length > 0 ? "saved":"empty");
            };
            await web.AddScriptToExecuteOnDocumentCreatedAsync(
                "localStorage.theme='"+(File.Exists(themeFile)?"light":"dark")+"';"+
                "localStorage.marketColors='"+(File.Exists(colorsFile)?"red-up":"green-up")+"';");
            web.Navigate(origin);
        } catch (WebView2RuntimeNotFoundException) {
            if (MessageBox.Show("请先安装 Microsoft Edge WebView2 运行时。打开微软下载页？",Text,MessageBoxButtons.YesNo)==DialogResult.Yes)
                Process.Start("https://developer.microsoft.com/microsoft-edge/webview2/");
            Close();
        } catch (Exception e) {
            if (!IsDisposed) { MessageBox.Show("启动失败，请重新打开或重新安装。\n"+e.Message,Text); Close(); }
        }
    }
}
