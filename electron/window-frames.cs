  // This class is compiled inside PrtsGameViewportWatcher. It is loaded from
  // the packaged native application, never from the online UI/rules directory.
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern IntPtr LoadLibraryExW(string name, IntPtr file, uint flags);
  [DllImport("kernel32.dll", CharSet = CharSet.Ansi, ExactSpelling = true)]
  static extern IntPtr GetProcAddress(IntPtr module, string name);
  [DllImport("user32.dll")]
  static extern bool PrintWindow(IntPtr hwnd, IntPtr dc, uint flags);
  [DllImport("user32.dll")]
  static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
  [DllImport("kernel32.dll")]
  static extern bool GetNamedPipeServerProcessId(Microsoft.Win32.SafeHandles.SafePipeHandle pipe, out uint pid);

  static bool SameTarget(TargetInfo a, TargetInfo b) {
    return a != null && b != null && a.TopHwnd == b.TopHwnd && a.GamePid == b.GamePid
      && a.RenderHwnd == b.RenderHwnd && a.RenderPid == b.RenderPid;
  }

  static bool MatchesSource(TargetInfo target, RECT rect) {
    uint pid;
    RECT actual;
    return target != null && !IsIconic(target.TopHwnd) && IsWindowVisible(target.TopHwnd)
      && !IsCloaked(target.TopHwnd) && IsWindowVisible(target.RenderHwnd)
      && GetWindowThreadProcessId(target.TopHwnd, out pid) != 0 && pid == target.GamePid
      && GetWindowThreadProcessId(target.RenderHwnd, out pid) != 0 && pid == target.RenderPid
      && GetAncestor(target.RenderHwnd, GA_ROOT) == target.TopHwnd
      && GetClientRectScreen(target.RenderHwnd, out actual) && RectEquals(rect, actual);
  }

  sealed class GameFrame : IDisposable {
    delegate IntPtr OpenFrames(IntPtr top, uint owner);
    delegate int ReadFrame(IntPtr handle, int x, int y, int w, int h, [Out] byte[] bytes, int capacity);
    delegate void CloseFrames(IntPtr handle);
    OpenFrames open;
    ReadFrame read;
    CloseFrames close;
    IntPtr session;
    TargetInfo source;
    RECT bounds;
    byte[] buffer;
    long retryWgc, lastUsed, nextPrint, missingSince = -1;
    int invalidFrames, reopenAttempts;
    static bool CompleteSurface(byte[] bytes, int width, int height) {
      // DWM may return transparent black for only the off-monitor part of
      // a window. A clipped edge must not become a new letterbox calibration.
      int opaque=0, transparent=0;
      for (int i=0; i<16; i++) {
        int x=(2*i+1)*width/32, y=(2*i+1)*height/32;
        if(bytes[(y*width+width/2)*4+3]>0) opaque++;
        if(bytes[(y*width)*4+3]==0) transparent++;
        if(bytes[(y*width+width-1)*4+3]==0) transparent++;
        if(bytes[x*4+3]==0) transparent++;
        if(bytes[((height-1)*width+x)*4+3]==0) transparent++;
      }
      return opaque==0 || transparent<15;
    }
    System.Threading.Tasks.Task<bool> printing;
    byte[] printBuffer;
    public string Backend = "idle";
    public bool Ready;
    public int Width { get { return bounds.Right - bounds.Left; } }
    public int Height { get { return bounds.Bottom - bounds.Top; } }

    public GameFrame() {
      try { SetThreadDpiAwarenessContext(new IntPtr(-4)); } catch {}
      string dll = Environment.GetEnvironmentVariable("PRTS_WINDOW_CAPTURE_DLL");
      if (string.IsNullOrEmpty(dll) || !System.IO.Path.IsPathRooted(dll)) return;
      // Resolve the native bridge once, by absolute path, with system-only imports.
      IntPtr lib = LoadLibraryExW(dll, IntPtr.Zero, 0x800);
      if (lib == IntPtr.Zero) return;
      close = (CloseFrames)Marshal.GetDelegateForFunctionPointer(GetProcAddress(lib,"CloseWindowFrames"),typeof(CloseFrames));
      read = (ReadFrame)Marshal.GetDelegateForFunctionPointer(GetProcAddress(lib,"ReadWindowFrame"),typeof(ReadFrame));
      open = (OpenFrames)Marshal.GetDelegateForFunctionPointer(GetProcAddress(lib,"OpenWindowFrames"),typeof(OpenFrames));
    }

    void ClosePool() {
      if (session != IntPtr.Zero) close(session);
      session = IntPtr.Zero;
    }
    void RetryPool(long now, bool resizing) {
      ClosePool();
      missingSince = -1;
      invalidFrames = 0;
      // Rebuild once on the next tick after a resize. A broken driver or
      // repeated size mismatch must not create a D3D device on every poll.
      retryWgc = now + (resizing && reopenAttempts == 0 ? 0 : 2000 << Math.Min(reopenAttempts,3));
      reopenAttempts = Math.Min(4,reopenAttempts+1);
    }
    public void Dispose() {
      ClosePool();
      source = null;
      buffer = printBuffer = null;
      retryWgc = nextPrint = 0;
      missingSince = -1;
      invalidFrames = reopenAttempts = 0;
      Ready = false;
      Backend = "idle";
    }
    public void Idle(long now) {
      Ready = false;
      if (source != null && now-lastUsed > 3000) Dispose();
    }

    // A missing or stale frame never becomes a negative scene vote.
    public bool Acquire(TargetInfo target, RECT rect, long now, bool requested) {
      Ready = false;
      int w = rect.Right-rect.Left, h = rect.Bottom-rect.Top;
      if (!SameTarget(source,target) || w != Width || h != Height) Dispose();
      if (w < 320 || h < 180 || w > MAX_CAPTURE_W || h > MAX_CAPTURE_H || !MatchesSource(target,rect)) {
        Backend = "unavailable";
        return false;
      }
      source = target;
      bounds = rect;
      lastUsed = now;
      if (buffer == null) buffer = new byte[w*h*4];
      if (open != null && now >= retryWgc) {
        bool opening = session == IntPtr.Zero;
        if (opening) session = open(target.TopHwnd,target.GamePid);
        if (session != IntPtr.Zero) {
          int code;
          Stopwatch wait = Stopwatch.StartNew();
          do {
            code = read(session,rect.Left,rect.Top,w,h,buffer,buffer.Length);
            if (code != 0 || wait.ElapsedMilliseconds >= (requested ? 220 : opening ? 80 : 0)) break;
            Thread.Sleep(8);
          } while (true);
          if (code == 1 && HasImage(buffer,w,h) && CompleteSurface(buffer,w,h)) {
            if (!MatchesSource(target,rect)) return false;
            invalidFrames = reopenAttempts = 0;
            missingSince = -1;
            Backend = "wgc";
            return Ready = true;
          }
          if (code == 0 || (code == 1 && ++invalidFrames < 3)) {
            // WGC publishes changes. An empty mailbox is normal on static
            // screens. Keep reading the same pool even if PrintWindow fails.
            if (missingSince < 0) missingSince = now;
            if (opening) Backend = "warming";
            if (!requested && now-missingSince < 400) return false;
          } else {
            RetryPool(now,code == -2);
            if (code == -2 && !requested && retryWgc == now) {
              Backend = "resizing";
              return false;
            }
          }
        } else RetryPool(now,false);
      }
      // PrintWindow is synchronous and a hung target can block it indefinitely.
      // Allow one background call at most. Never consume a timed-out result.
      if ((now < nextPrint && !requested) || (printing != null && !printing.IsCompleted)) return false;
      if (printBuffer == null || printBuffer.Length != buffer.Length) printBuffer = new byte[buffer.Length];
      byte[] output = printBuffer;
      printing = System.Threading.Tasks.Task.Factory.StartNew(delegate {
        try { return PrintClient(target,rect,output); } catch { return false; }
      });
      if (!printing.Wait(requested ? 320 : 120) || !printing.Result || !HasImage(output,w,h)
          || !CompleteSurface(output,w,h) || !MatchesSource(target,rect)) {
        nextPrint = now + 600;
        // Only sustained silence AND a failed fallback justify restarting a
        // stalled pool. When both backends fail, recheck WGC after 0.5–4 s.
        if (missingSince >= 0 && now-missingSince >= 2500) RetryPool(now,false);
        if (retryWgc > now) retryWgc = Math.Min(retryWgc,now + (500 << Math.Max(0,reopenAttempts-1)));
        Backend = "unavailable";
        return false;
      }
      printBuffer = buffer;
      buffer = output;
      Backend = "printwindow";
      missingSince = -1;
      nextPrint = now + 160;
      return Ready = true;
    }

    static bool PrintClient(TargetInfo target, RECT rect, byte[] dest) {
      IntPtr context = IntPtr.Zero;
      try { context = SetThreadDpiAwarenessContext(new IntPtr(-4)); } catch {}
      IntPtr dc = IntPtr.Zero, bmp = IntPtr.Zero, old = IntPtr.Zero, bits;
      try {
        RECT top;
        if (!MatchesSource(target,rect) || !GetClientRectScreen(target.TopHwnd,out top)) return false;
        int tw = top.Right-top.Left, th = top.Bottom-top.Top;
        int x = rect.Left-top.Left, y = rect.Top-top.Top, w = rect.Right-rect.Left, h = rect.Bottom-rect.Top;
        if (tw > 9000 || th > 5000 || x < 0 || y < 0 || x+w > tw || y+h > th) return false;
        dc = CreateCompatibleDC(IntPtr.Zero);
        if (dc == IntPtr.Zero) return false;
        BITMAPINFO bmi = new BITMAPINFO();
        bmi.bmiHeader.biSize = (uint)Marshal.SizeOf(typeof(BITMAPINFOHEADER));
        bmi.bmiHeader.biWidth = tw;
        bmi.bmiHeader.biHeight = -th;
        bmi.bmiHeader.biPlanes = 1;
        bmi.bmiHeader.biBitCount = 32;
        bmp = CreateDIBSection(dc, ref bmi, DIB_RGB_COLORS, out bits, IntPtr.Zero, 0);
        if (bmp == IntPtr.Zero || bits == IntPtr.Zero) return false;
        old = SelectObject(dc,bmp);
        if (old == IntPtr.Zero || !PrintWindow(target.TopHwnd,dc,3) || !GdiFlush()) return false;
        RECT check;
        if (!GetClientRectScreen(target.TopHwnd,out check) || !RectEquals(top,check)) return false;
        if (w == tw) Marshal.Copy(IntPtr.Add(bits,y*tw*4),dest,0,w*h*4);
        else for (int i=0; i<h; i++) Marshal.Copy(IntPtr.Add(bits,((y+i)*tw+x)*4),dest,i*w*4,w*4);
        return true;
      } finally {
        if (old != IntPtr.Zero) SelectObject(dc,old);
        if (bmp != IntPtr.Zero) DeleteObject(bmp);
        if (dc != IntPtr.Zero) DeleteDC(dc);
        if (context != IntPtr.Zero) SetThreadDpiAwarenessContext(context);
      }
    }

    static bool HasImage(byte[] pixels, int width, int height) {
      int low=765, high=0, lit=0;
      for (int y=height/32; y<height; y+=Math.Max(1,height/16)) {
        for (int x=width/48; x<width; x+=Math.Max(1,width/24)) {
          int i=(y*width+x)*4, sum=pixels[i]+pixels[i+1]+pixels[i+2];
          if (sum>48) lit++;
          low=Math.Min(low,sum); high=Math.Max(high,sum);
        }
      }
      return lit>=5 && high-low>=24;
    }

    public bool Crop(int x, int y, int w, int h, ref byte[] dest) {
      x-=bounds.Left; y-=bounds.Top;
      if (!Ready || x<0 || y<0 || w<=0 || h<=0 || x+w>Width || y+h>Height) return false;
      if (dest==null || dest.Length!=w*h*4) dest=new byte[w*h*4];
      if (w==Width) Buffer.BlockCopy(buffer,y*w*4,dest,0,w*h*4);
      else for (int j=0; j<h; j++) Buffer.BlockCopy(buffer,((y+j)*Width+x)*4,dest,j*w*4,w*4);
      return true;
    }

    public bool Scale(int x, int y, int w, int h, int dw, int dh, ref byte[] dest) {
      x-=bounds.Left; y-=bounds.Top;
      if (!Ready || x<0 || y<0 || w<160 || h<90 || x+w>Width || y+h>Height || dw<1 || dh<1) return false;
      if (dest==null || dest.Length!=dw*dh*4) dest=new byte[dw*dh*4];
      for (int j=0; j<dh; j++) {
        int row=((y+(2*j+1)*h/(2*dh))*Width+x)*4;
        for (int i=0; i<dw; i++) {
          int from=row+((2*i+1)*w/(2*dw))*4, to=(j*dw+i)*4;
          dest[to]=buffer[from]; dest[to+1]=buffer[from+1]; dest[to+2]=buffer[from+2]; dest[to+3]=255;
        }
      }
      return true;
    }
    public byte[] Pixels { get { return Ready ? buffer : null; } }
  }

  // OCR obtains bounded BGRA bytes over a one-use local pipe. Normal watcher
  // stdout remains a small JSON status stream. Never save frames to disk.
  sealed class FrameRequest {
    public string Nonce;
    public int Generation;
    public bool Preview, Manual;
    public static FrameRequest Parse(string line, string nonce) {
      int generation; bool preview, manual;
      if (nonce == null || nonce.Length != 32 || !TryParseJsonInt(line,"generation",out generation)
          || !TryParseJsonBool(line,"preview",out preview) || !TryParseJsonBool(line,"manual",out manual)) return null;
      foreach (char c in nonce) if (!Uri.IsHexDigit(c)) return null;
      return new FrameRequest { Nonce=nonce, Generation=generation, Preview=preview, Manual=manual };
    }

    public void Reply(uint parent, GameFrame frame, RECT rect) {
      byte[] bytes = null;
      int w = rect.Right-rect.Left, h = rect.Bottom-rect.Top, dw=0, dh=0;
      if (frame != null && frame.Ready && w>0 && h>0) {
        double scale = Math.Min(1.0,Math.Min((Preview ? 320.0 : 1920.0)/w,(Preview ? 180.0 : 1080.0)/h));
        dw = (int)Math.Round(w*scale); dh = (int)Math.Round(h*scale);
        if (!frame.Scale(rect.Left,rect.Top,w,h,dw,dh,ref bytes)) bytes=null;
      }
      ThreadPool.QueueUserWorkItem(delegate {
        try {
          using (var pipe = new System.IO.Pipes.NamedPipeClientStream(".","prts-frame-"+Nonce,System.IO.Pipes.PipeDirection.Out)) {
            pipe.Connect(350);
            uint server;
            if (!GetNamedPipeServerProcessId(pipe.SafePipeHandle,out server) || server != parent || bytes == null) return;
            using (var writer = new System.IO.BinaryWriter(pipe)) {
              writer.Write(Generation); writer.Write(dw); writer.Write(dh); writer.Write(bytes);
            }
          }
        } catch {} // Request cancelled, expired or watcher replaced.
      });
    }
  }
  static FrameRequest _pendingFrame;
