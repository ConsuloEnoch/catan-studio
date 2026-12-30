using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;

class StudioIcon {
    static byte[] Render(int size){
        using(var b=new Bitmap(size,size,PixelFormat.Format32bppArgb))
        using(var g=Graphics.FromImage(b))
        using(var ink=new SolidBrush(Color.FromArgb(10,32,45)))
        using(var gold=new SolidBrush(Color.FromArgb(250,205,127)))
        using(var line=new Pen(gold,2.1f))
        using(var wave=new Pen(Color.FromArgb(105,210,207),3.2f)){
            g.SmoothingMode=SmoothingMode.AntiAlias;
            g.ScaleTransform(size/64f,size/64f);
            PointF[] hex={new PointF(32,1),new PointF(59,16),new PointF(59,48),new PointF(32,63),new PointF(5,48),new PointF(5,16)};
            g.FillPolygon(ink,hex);
            g.DrawPolygon(line,hex);
            var sail=new GraphicsPath();
            sail.AddLine(32,11,32,36);sail.AddLine(32,36,15,36);
            sail.AddBezier(15,36,24,30,29,21,32,11);sail.CloseFigure();
            sail.AddLine(35,18,35,36);sail.AddLine(35,36,48,36);
            sail.AddBezier(48,36,46,28,42,22,35,18);sail.CloseFigure();
            sail.AddLine(13,39,51,39);sail.AddLine(51,39,44,47);sail.AddLine(44,47,21,47);sail.CloseFigure();
            g.FillPath(gold,sail);sail.Dispose();
            wave.StartCap=LineCap.Round;wave.EndCap=LineCap.Round;
            g.DrawBezier(wave,21,50,29,45,35,55,43,49);
            using(var stream=new MemoryStream()) {b.Save(stream,ImageFormat.Png);return stream.ToArray();}
        }
    }
    static void Main(string[] args) {
        int[] sizes={16,24,32,40,48,64,128,256};
        using(var w=new BinaryWriter(File.Create(args[0]))){
            w.Write((short)0);w.Write((short)1);w.Write((short)sizes.Length);
            int pos=6+16*sizes.Length;
            byte[][] all=new byte[sizes.Length][];
            for(int i=0;i<sizes.Length;i++){
                int s=sizes[i];all[i]=Render(s);
                w.Write((byte)(s%256));w.Write((byte)(s%256));w.Write((short)0);
                w.Write((short)1);w.Write((short)32);w.Write(all[i].Length);w.Write(pos);
                pos+=all[i].Length;
            }
            foreach(var data in all)w.Write(data);
        }
    }
}
