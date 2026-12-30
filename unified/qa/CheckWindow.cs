using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Reflection;
using System.Threading;
using System.Windows.Forms;

class CheckWindow {
    static bool ok;
    [STAThread] static int Main(string[] paths) {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        var target=Assembly.LoadFrom(Path.GetFullPath(paths[0]));
        var config=Activator.CreateInstance(target.GetType("Studio.Options"),new object[]{new[]{ "--no-browser","--port","0","--profile",Path.GetFullPath(paths[1]) }});
        using(var app=(IDisposable)Activator.CreateInstance(target.GetType("Studio.Engine"),config))
        using(var signal=new EventWaitHandle(false,EventResetMode.AutoReset))
        using(var form=(Form)Activator.CreateInstance(target.GetType("Studio.HostWindow"),app,signal)){
            form.ShowInTaskbar=false;form.Opacity=0;
            form.StartPosition=FormStartPosition.Manual;
            form.Location=new Point(-28000,-28000);
            var tick=new System.Windows.Forms.Timer {Interval=450};
            var sw=Stopwatch.StartNew();
            tick.Tick+=(s,e)=>{
                if(sw.Elapsed.TotalSeconds>110){tick.Stop();form.Close();return;}
                foreach(Control ctl in form.Controls){
                    if(ctl is Button && ctl.Text=="打开游戏" && ctl.Enabled){
                        tick.Stop();
                        using(var image=new Bitmap(form.Width,form.Height)){
                            form.DrawToBitmap(image,new Rectangle(Point.Empty,form.Size));image.Save(paths[2],System.Drawing.Imaging.ImageFormat.Png);
                        }
                        Console.WriteLine("Window loaded, launch ready in "+sw.Elapsed.TotalSeconds+" seconds");
                        ok=true;
                        form.Close();return;
                    }
                }
            };
            tick.Start();
            Application.Run(form);
        }
        return ok?0:1;
    }
}
