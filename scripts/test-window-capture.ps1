# Opt-in Windows integration check. Use two non-activating, nearly transparent
# windows behind the user's apps. DWM can omit off-desktop pixels entirely.
# Only our own synthetic window is read.
param([switch]$RequireWgc, [string]$CaptureDll = '')
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
if (-not $CaptureDll) { $CaptureDll = Join-Path $root 'work/windows-capture/window-capture.dll' }
$env:PRTS_WINDOW_CAPTURE_DLL = (Resolve-Path -LiteralPath $CaptureDll).Path
Push-Location $root
try {
    $text = @'
const { PS_VIEWPORT_WATCHER_SCRIPT: s } = require('./electron/game-overlay.cjs');
const cs = s.split("$cs = @'")[1].split("\n'@")[0];
process.stdout.write(Buffer.from(cs, 'utf8').toString('base64'));
'@ | node.exe -
    $cs = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($text))
} finally { Pop-Location }
$exercise = @'
  sealed class Fixture : System.Windows.Forms.Form {
    protected override bool ShowWithoutActivation { get { return true; } }
    public Fixture(int x, int y, int w, int h, System.Drawing.Color color) {
      ShowInTaskbar=false;
      Opacity=0.01;
      StartPosition=System.Windows.Forms.FormStartPosition.Manual;
      FormBorderStyle=System.Windows.Forms.FormBorderStyle.None;
      SetBounds(x,y,w,h);
      BackColor=color;
    }
  }
  public static string Exercise(bool requireWgc) {
    EnablePerMonitorDpiAwareness();
    int left=System.Windows.Forms.Screen.PrimaryScreen.Bounds.Left+6;
    ManualResetEvent ready=new ManualResetEvent(false);
    Fixture game=null, cover=null;
    IntPtr target=IntPtr.Zero;
    Thread ui=new Thread(delegate() {
      try { SetThreadDpiAwarenessContext(new IntPtr(-4)); } catch {}
      using (game=new Fixture(left,30,800,450,System.Drawing.Color.Navy))
      using (cover=new Fixture(left+45,70,265,135,System.Drawing.Color.Magenta)) {
        game.Paint+=delegate(object sender,System.Windows.Forms.PaintEventArgs e) {
          e.Graphics.FillRectangle(System.Drawing.Brushes.Lime,45,40,265,135);
          e.Graphics.FillRectangle(System.Drawing.Brushes.Gold,410,220,35,35);
        };
        using (var timer=new System.Windows.Forms.Timer()) {
          timer.Interval=80;
          timer.Tick+=delegate { game.Invalidate(); };
          timer.Start();
          game.Show();
          game.SendToBack();
          game.Refresh();
          cover.Show();
          cover.SendToBack();
          game.SendToBack();
          target=game.Handle;
          ready.Set();
          System.Windows.Forms.Application.Run(game);
        }
      }
    });
    ui.IsBackground=true;
    ui.SetApartmentState(ApartmentState.STA);
    ui.Start();
    if (!ready.WaitOne(4000)) throw new Exception("test window did not become ready");
    try {
      uint pid=(uint)Process.GetCurrentProcess().Id;
      RECT rect;
      if (!GetClientRectScreen(target,out rect)) throw new Exception("missing target");
      var info=BuildTargetInfo("pc",target,pid,rect,false,false);
      Stopwatch sw=Stopwatch.StartNew();
      string backend="";
      using(var frame=new GameFrame()) {
        for (int phase=0;phase<3;phase++) {
          if (phase==1) game.Invoke((Action)delegate { game.SetBounds(left+30,55,800,450); });
          if (phase==2) game.Invoke((Action)delegate { game.SetBounds(left+30,55,930,540); });
          if (!GetClientRectScreen(target,out rect)) throw new Exception("lost fixture");
          int got=0;
          long until=sw.ElapsedMilliseconds+4500;
          while (got<3 && sw.ElapsedMilliseconds<until) {
            Thread.Sleep(130);
            if (!frame.Acquire(info,rect,sw.ElapsedMilliseconds,false)) continue;
            var bytes=frame.Pixels;
            int p=(80*frame.Width+100)*4;
            if(bytes[p+1]<200 || bytes[p]>50 || bytes[p+2]>50) throw new Exception("overlaid pixels or shifted origin");
            if(requireWgc && frame.Backend!="wgc") throw new Exception("expected WGC, got "+frame.Backend);
            byte[] region=null;
            if(!frame.Crop(rect.Left+410,rect.Top+220,10,10,ref region) || region[2]<200 || region[1]<160)
              throw new Exception("ROI crop shifted");
            backend=frame.Backend;
            got++;
          }
          if (got!=3) throw new Exception("fresh frame timeout: "+frame.Backend);
        }
        var wrong=BuildTargetInfo("pc",target,pid+1,rect,false,false);
        if(frame.Acquire(wrong,rect,sw.ElapsedMilliseconds,true) || frame.Pixels!=null)
          throw new Exception("accepted foreign PID");
      }
      using(var fallback=new GameFrame()) {
        fallback.DisableWgcForTest();
        if(!fallback.Acquire(info,rect,sw.ElapsedMilliseconds,true) || fallback.Backend!="printwindow")
          throw new Exception("PrintWindow failed");
        int p=(80*fallback.Width+100)*4;
        if(fallback.Pixels[p+1]<200 || fallback.Pixels[p]>50) throw new Exception("PrintWindow source mismatch");
      }
      return "PASS: "+backend+", 9 fresh frames, overlay isolation, move, resize, PID rejection, PrintWindow";
    } finally {
      game.BeginInvoke((Action)delegate { game.Close(); });
      ui.Join(1500);
    }
  }
'@
$cs = $cs.Replace('public GameFrame() {', 'public void DisableWgcForTest() { open=null; } public GameFrame() {')
$cs = $cs.Insert($cs.LastIndexOf('}'), $exercise)
Add-Type -TypeDefinition $cs -Language CSharp -ReferencedAssemblies 'System.dll','System.Core.dll','System.Drawing.dll','System.Windows.Forms.dll'
[PrtsGameViewportWatcher]::Exercise([bool]$RequireWgc)
