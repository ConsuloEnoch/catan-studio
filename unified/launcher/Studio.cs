using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;

[assembly: AssemblyTitle("卡坦岛工作台")]
[assembly: AssemblyProduct("Catan Studio")]
[assembly: AssemblyDescription("经典版与航海版 · 本机对战与好友联机")]
[assembly: AssemblyVersion("2.3.0.0")]
[assembly: AssemblyFileVersion("2.3.0.0")]

namespace Studio {
    internal sealed class Options {
        public string Root = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "CatanStudio");
        public int Port = 5030;
        public bool Hidden, Browser = true;
        public string Data { get { return Path.Combine(Root, "saves"); } }
        public Options(string[] args) {
            for(int i=0;i<args.Length;i++) {
                switch(args[i]) {
                    case "--no-browser": Browser=false; break;
                    case "--headless": Hidden=true; Browser=false; break;
                    case "--profile":
                        Root=Path.GetFullPath(args[++i]);
                        if (Root.StartsWith(@"\\") || Root==Path.GetPathRoot(Root)) throw new ArgumentException("请选择本机文件夹");
                        break;
                    case "--port":
                        if(!int.TryParse(args[++i], out Port)||Port<0||Port>65535) throw new ArgumentException("无效的端口");
                        break;
                    default: throw new ArgumentException("不支持的启动参数");
                }
            }
        }
    }

    internal static class Assets {
        public static string Fingerprint(Stream source) {
            using(var hasher=SHA256.Create()) return BitConverter.ToString(hasher.ComputeHash(source)).Replace("-","").ToLowerInvariant();
        }
        public static string Hash(byte[] bytes) {
            using(var stream=new MemoryStream(bytes)) return Fingerprint(stream);
        }
        static string Inside(string dir, string name) {
            if(name.Length==0||name.Contains("\\")||name.Contains(":")||name.StartsWith("/")||name.Contains("../"))
                throw new InvalidDataException("程序包包含无效路径");
            string target=Path.GetFullPath(Path.Combine(dir,name.Replace('/','\\')));
            if(!target.StartsWith(dir+Path.DirectorySeparatorChar,StringComparison.OrdinalIgnoreCase))
                throw new InvalidDataException("程序包路径越界");
            return target;
        }
        static bool Good(string dir, Dictionary<string,string> files) {
            try {
                if(!Directory.Exists(dir)||(File.GetAttributes(dir)&FileAttributes.ReparsePoint)!=0) return false;
                var pending=new Queue<string>();
                pending.Enqueue(dir);
                int count=0;
                while(pending.Count>0) {
                    foreach(var p in Directory.EnumerateFileSystemEntries(pending.Dequeue())) {
                        var attrs=File.GetAttributes(p);
                        if((attrs&FileAttributes.ReparsePoint)!=0)return false;
                        if((attrs&FileAttributes.Directory)!=0){pending.Enqueue(p);continue;}
                        string expected,name=p.Substring(dir.Length+1).Replace('\\','/');
                        if(!files.TryGetValue(name,out expected))return false;
                        using(var f=File.OpenRead(p)) if(Fingerprint(f)!=expected)return false;
                        count++;
                    }
                }
                return count==files.Count;
            } catch(IOException) {return false;} catch(UnauthorizedAccessException){return false;}
        }
        public static string Prepare(Options options, Action<string> stage) {
            var assembly=Assembly.GetExecutingAssembly();
            var files=new Dictionary<string,string>(StringComparer.OrdinalIgnoreCase);
            string hash;
            using(var list=assembly.GetManifestResourceStream("studio.manifest")){
                hash=Fingerprint(list);
                list.Position=0;
                using(var reader=new StreamReader(list,Encoding.UTF8)){
                    string line;
                    while((line=reader.ReadLine())!=null) {
                        if(line.Length<=66)throw new InvalidDataException("清单不完整");
                        files.Add(line.Substring(66),line.Substring(0,64));
                    }
                }
            }
            string version=Path.Combine(options.Root,"runtime",hash.Substring(0,16));
            string dest=version;
            for(int i=1;Directory.Exists(dest);i++){
                if(Good(dest,files))return dest;
                dest=version+"-"+i;
            }
            stage("首次启动，正在准备游戏文件…");
            Directory.CreateDirectory(Path.GetDirectoryName(dest));
            // Extraction is isolated. A second launch never trusts a partial directory.
            string temp=dest+".building-"+Guid.NewGuid().ToString("N").Substring(0,8);
            Directory.CreateDirectory(temp);
            using(var payload=assembly.GetManifestResourceStream("studio.payload"))
            using(var zip=new ZipArchive(payload,ZipArchiveMode.Read,false,Encoding.UTF8)) {
                if(zip.Entries.Count!=files.Count)throw new InvalidDataException("程序包文件数量不匹配");
                int n=0;
                foreach(var entry in zip.Entries) {
                    string expected;
                    if(!files.TryGetValue(entry.FullName,out expected))throw new InvalidDataException("未识别的资源");
                    string target=Inside(temp,entry.FullName);
                    Directory.CreateDirectory(Path.GetDirectoryName(target));
                    using(var input=entry.Open())
                    using(var output=new FileStream(target,FileMode.CreateNew,FileAccess.ReadWrite,FileShare.None,65536)){
                        input.CopyTo(output);output.Position=0;
                        if(Fingerprint(output)!=expected)throw new InvalidDataException("资源校验失败，请重新获取 EXE");
                    }
                    if(++n%160==0)stage("首次启动，正在准备游戏文件　"+(100*n/files.Count)+"%");
                }
            }
            Directory.Move(temp,dest);
            return dest;
        }
    }

    // Close only processes owned by this launcher, including an optional guest tunnel.
    internal sealed class ChildGroup : IDisposable {
        [StructLayout(LayoutKind.Sequential)] struct Limits {
            public long PerProcess, PerJob;
            public uint Flags;
            public UIntPtr Min,Max;
            public uint Active;
            public UIntPtr Affinity;
            public uint Priority,Schedule;
        }
        [StructLayout(LayoutKind.Sequential)] struct Extended {
            public Limits Limits;
            public ulong A,B,C,D,E,F;
            public UIntPtr ProcessLimit,JobLimit,PeakProcess,PeakJob;
        }
        [DllImport("kernel32.dll",CharSet=CharSet.Unicode)] static extern IntPtr CreateJobObject(IntPtr attr,string name);
        [DllImport("kernel32.dll")] static extern bool SetInformationJobObject(IntPtr job,int info,ref Extended limits,uint len);
        [DllImport("kernel32.dll")] static extern bool AssignProcessToJobObject(IntPtr job,IntPtr proc);
        [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
        IntPtr handle;
        public void Bind(Process process){
            handle=CreateJobObject(IntPtr.Zero,null);
            if(handle==IntPtr.Zero)return;
            var info=new Extended();
            info.Limits.Flags=0x2000;
            if(!SetInformationJobObject(handle,9,ref info,(uint)Marshal.SizeOf(info)) || !AssignProcessToJobObject(handle,process.Handle)) Dispose();
        }
        public void Dispose(){
            if(handle!=IntPtr.Zero){CloseHandle(handle);handle=IntPtr.Zero;}
        }
    }

    internal sealed class Engine:IDisposable{
        public readonly Options Options;
        Process child;
        readonly ChildGroup group=new ChildGroup();
        readonly object gate=new object();
        bool stopped;
        public string Address {get;private set;}
        public Engine(Options config){Options=config;}
        public bool Done {get{return child!=null && child.HasExited;}}
        static string Quote(string value) {
            if(value.IndexOf('"')>=0)throw new ArgumentException("无效的文件路径");
            return "\""+value.TrimEnd('\\')+"\"";
        }
        public void Start(Action<string> stage){
            Directory.CreateDirectory(Options.Root);
            string app=Assets.Prepare(Options,stage);
            stage("正在载入经典版和航海版…");
            Directory.CreateDirectory(Options.Data);
            string directory=Path.GetDirectoryName(Application.ExecutablePath);
            var log=new StringBuilder();
            var start=new ProcessStartInfo(Path.Combine(app,@"py\python.exe"),
                @"-I -B -s -X utf8 host\main.py --pipe --port "+Options.Port+
                " --data "+Quote(Options.Data)+" --exe-dir "+Quote(directory)){
                UseShellExecute=false,WorkingDirectory=app,CreateNoWindow=true,
                RedirectStandardOutput=true,RedirectStandardError=true,RedirectStandardInput=true,
                StandardOutputEncoding=Encoding.UTF8,StandardErrorEncoding=Encoding.UTF8
            };
            start.EnvironmentVariables["OMP_NUM_THREADS"]="1";
            start.EnvironmentVariables["OPENBLAS_NUM_THREADS"]="1";
            start.EnvironmentVariables["MKL_NUM_THREADS"]="1";
            start.EnvironmentVariables["PYTHONUTF8"]="1";
            start.EnvironmentVariables["PATH"]=Path.Combine(app,"py")+";"+Path.Combine(app,@"py\DLLs")+";"+Environment.GetEnvironmentVariable("PATH");
            var ready=new TaskCompletionSource<int>();
            lock(gate){
                if(stopped)return;
                child=new Process {StartInfo=start};
                child.OutputDataReceived+=(o,e)=>{
                    int port;
                    if(e.Data!=null && e.Data.StartsWith("STUDIO-READY ",StringComparison.Ordinal) &&
                       int.TryParse(e.Data.Substring(13),out port) && port>0 && port<=65535)
                        ready.TrySetResult(port);
                };
                child.ErrorDataReceived+=(o,e)=>{
                    if(e.Data!=null && !ready.Task.IsCompleted)
                        lock(log) if(log.Length<5000)log.AppendLine(e.Data);
                };
                child.Start();group.Bind(child);
                child.BeginOutputReadLine(); child.BeginErrorReadLine();
            }
            var clock=Stopwatch.StartNew();
            while(!ready.Task.Wait(150)){
                if(child.HasExited) {
                    child.WaitForExit();
                    lock(log) {
                        if(log.Length>0)File.WriteAllText(Path.Combine(Options.Root,"startup-error.txt"),log.ToString(),Encoding.UTF8);
                    }
                    throw new InvalidOperationException("游戏服务启动失败。请查看本机工作台文件夹中的 startup-error.txt。");
                }
                if(clock.Elapsed.TotalSeconds>110)throw new TimeoutException("游戏服务启动超时，请重新打开程序。");
            }
            Address="http://127.0.0.1:"+ready.Task.Result+"/";
        }
        public void Open(string page) {
            if(Address==null)return;
            Process.Start(new ProcessStartInfo(Address+page){UseShellExecute=true});
        }
        public void Dispose(){
            lock(gate){
                if(stopped)return;
                stopped=true;
                try{
                    if(child!=null && !child.HasExited){
                        try {child.StandardInput.WriteLine("stop");child.StandardInput.Close();} catch(IOException){}
                        if(!child.WaitForExit(15000))child.Kill();
                    }
                } catch(InvalidOperationException){} catch(System.ComponentModel.Win32Exception){}
                finally {group.Dispose();}
            }
        }
    }

    internal sealed class HostWindow : Form {
        readonly Engine backend;
        readonly EventWaitHandle openSignal;
        readonly Label note=new Label(), link=new Label(), help=new Label(), summary=new Label();
        readonly Button open=new Button(), saves=new Button(), exit=new Button();
        readonly System.Windows.Forms.Timer timer=new System.Windows.Forms.Timer();
        readonly Color gold=Color.FromArgb(241,197,120), dim=Color.FromArgb(173,197,209);
        bool loaded,closing,failed;
        public HostWindow(Engine backend,EventWaitHandle signal) {
            this.backend=backend; openSignal=signal;
            AutoScaleDimensions=new SizeF(96,96);
            AutoScaleMode=AutoScaleMode.Dpi;
            Text="卡坦岛工作台";
            Icon=Icon.ExtractAssociatedIcon(Application.ExecutablePath);
            Font=new Font("Microsoft YaHei UI",9f);
            StartPosition=FormStartPosition.CenterScreen;
            FormBorderStyle=FormBorderStyle.FixedSingle;
            MaximizeBox=false;
            BackColor=Color.FromArgb(12,26,36);
            ForeColor=Color.FromArgb(246,241,232);
            ClientSize=new Size(490,257);
            var logo=new PictureBox {Image=Icon.ToBitmap(), SizeMode=PictureBoxSizeMode.Zoom, Bounds=new Rectangle(25,24,42,42)};
            Controls.Add(logo);
            AddLabel(new Label(), "卡坦岛工作台",79,18,213,31,14,ForeColor,true);
            AddLabel(new Label(), "经典版   /   航海版",80,50,250,23,9,gold,false);
            var version=new Label();
            AddLabel(version,"v2.3.0",373,26,90,29,9,dim,false);
            version.TextAlign=ContentAlignment.MiddleRight;
            Controls.Add(new Panel{BackColor=Color.FromArgb(40,62,75),Bounds=new Rectangle(26,86,438,1)});
            AddLabel(note,"正在检查游戏文件…",26,98,444,25,10,ForeColor,true);
            AddLabel(link,"",26,125,442,24,9,Color.FromArgb(135,220,210),false);
            AddLabel(help,"请保留此窗口。退出后，朋友将无法连接房间。",26,152,444,26,9,dim,false);
            AddButton(open,"打开游戏",26,194,156,true);
            AddButton(saves,"存档目录",193,194,127,false);
            AddButton(exit,"退出程序",331,194,133,false);
            open.Enabled=saves.Enabled=false;
            open.Click+=(o,e)=>OpenLobby();
            saves.Click+=(o,e)=> {
                string path=failed?backend.Options.Root:backend.Options.Data;
                if(Directory.Exists(path))Process.Start(new ProcessStartInfo(path){UseShellExecute=true});
            };
            exit.Click+=(o,e)=>Close();
            timer.Interval=300;
            timer.Tick+=(o,e)=>{
                if(!loaded)return;
                if(backend.Done){ Close();return; }
                if(openSignal.WaitOne(0)){
                    WindowState=FormWindowState.Normal;
                    if(backend.Options.Browser)OpenLobby(); else Activate();
                }
            };
            Shown+=LoadGame;
            FormClosing+=CloseGame;
        }
        void AddLabel(Label label,string value,int x,int y,int w,int h,float size,Color c,bool bold) {
            label.Font=new Font("Microsoft YaHei UI",size,bold?FontStyle.Bold:FontStyle.Regular);
            label.Text=value;label.ForeColor=c;label.Bounds=new Rectangle(x,y,w,h);
            label.TextAlign=ContentAlignment.MiddleLeft;
            label.AutoEllipsis=true;
            Controls.Add(label);
        }
        void AddButton(Button btn,string value,int x,int y,int w,bool primary){
            btn.Text=value;
            btn.Bounds=new Rectangle(x,y,w,39);
            btn.FlatStyle=FlatStyle.Flat;
            btn.FlatAppearance.BorderSize=0;
            btn.BackColor=primary?gold:Color.FromArgb(32,54,69);
            btn.ForeColor=primary?Color.FromArgb(18,32,40):ForeColor;
            btn.Cursor=Cursors.Hand;
            btn.Font=new Font("Microsoft YaHei UI",9f,FontStyle.Bold);
            Controls.Add(btn);
        }
        void OpenLobby(){
            try{backend.Open("");}
            catch(Exception){note.Text="无法打开默认浏览器，请复制下方地址。";ClipboardHint();}
        }
        void ClipboardHint(){
            link.Cursor=Cursors.Hand;
            link.Click+=(o,e)=>{try{Clipboard.SetText(backend.Address);note.Text="已复制本机游戏地址";}catch(ExternalException){}};
        }
        async void LoadGame(object sender,EventArgs args) {
            var progress=new Progress<string>(s=>{if(!closing&&!loaded)note.Text=s;});
            try{
                await Task.Run(()=>backend.Start(s=>((IProgress<string>)progress).Report(s)));
                if(closing)return;
                loaded=true;
                open.Enabled=saves.Enabled=true;
                note.Text="游戏服务已启动";
                link.Text=backend.Address;
                ClipboardHint();
                if(backend.Options.Browser)OpenLobby();
                timer.Start();
            } catch(Exception ex) {
                if(closing)return;
                failed=true;note.Text="游戏服务未能启动";
                link.Text=ex.GetBaseException().Message;help.Text="请确认磁盘空间充足，或在存档目录中查看启动日志。";
                saves.Enabled=true;open.Text="启动失败";
            }
        }
        async void CloseGame(object sender,FormClosingEventArgs e){
            if(closing)return;
            e.Cancel=true;
            closing=true;
            timer.Stop();
            open.Enabled=saves.Enabled=exit.Enabled=false;
            note.Text="正在关闭游戏和联机服务…";
            await Task.Run(()=>backend.Dispose());
            Close();
        }
    }

    internal static class Program {
        [STAThread] static int Main(string[] args) {
            Options cfg=null;
            try {
                cfg=new Options(args);
                string id=Assets.Hash(Encoding.UTF8.GetBytes(cfg.Root.ToUpperInvariant())).Substring(0,18);
                bool first;
                using(var mutex=new Mutex(true,@"Local\CatanStudio-"+id,out first))
                using(var signal=new EventWaitHandle(false,EventResetMode.AutoReset,@"Local\CatanStudio-Open-"+id)){
                    if(!first){signal.Set();return 0;}
                    try{
                        using(var app=new Engine(cfg)){
                            if(cfg.Hidden){
                                app.Start(s=>{});
                                Console.WriteLine("STUDIO-READY "+app.Address);
                                while(!app.Done)Thread.Sleep(200);
                            } else {
                                Application.EnableVisualStyles();
                                Application.SetCompatibleTextRenderingDefault(false);
                                Application.Run(new HostWindow(app,signal));
                            }
                        }
                    } finally {mutex.ReleaseMutex();}
                }
                return 0;
            } catch(Exception e) {
                if(cfg!=null && cfg.Hidden)Console.Error.WriteLine(e.GetBaseException().Message);
                else MessageBox.Show(e.GetBaseException().Message,"卡坦岛工作台",MessageBoxButtons.OK,MessageBoxIcon.Error);
                return 1;
            }
        }
    }
}
