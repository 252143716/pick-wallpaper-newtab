// WASAPI shared render endpoint only. Emit two sets of 64 magnitudes, never PCM.
// Also dispatches Windows SMTC media info stream ("media") and media controls ("control <cmd>").
using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;
using System.Diagnostics;

[ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]
class DeviceEnumerator {}
[ComImport, InterfaceType(ComInterfaceType.InterfaceIsIUnknown), Guid("A95664D2-9614-4F35-A746-DE8DB63617E6")]
interface IDevices {
    void EnumEndpoints();
    void GetDefaultAudioEndpoint(int flow, int role, out IDevice device);
}
[ComImport, InterfaceType(ComInterfaceType.InterfaceIsIUnknown), Guid("D666063F-1587-4E43-81F1-B948E807363F")]
interface IDevice {
    void Activate(ref Guid iid, uint context, IntPtr args, [MarshalAs(UnmanagedType.IUnknown)] out object value);
    void OpenPropertyStore();
    void GetId([MarshalAs(UnmanagedType.LPWStr)] out string id);
}
[ComImport, InterfaceType(ComInterfaceType.InterfaceIsIUnknown), Guid("1CB9AD4C-DBFA-4c32-B178-C2F568A703B2")]
interface IAudioClient {
    void Initialize(int mode, uint flags, long duration, long periodicity, IntPtr format, IntPtr session);
    void GetBufferSize(); void GetStreamLatency(); void GetCurrentPadding(); void IsFormatSupported();
    void GetMixFormat(out IntPtr format);
    void GetDevicePeriod();
    void Start(); void Stop(); void Reset(); void SetEventHandle();
    void GetService(ref Guid iid, [MarshalAs(UnmanagedType.IUnknown)] out object value);
}
[ComImport, InterfaceType(ComInterfaceType.InterfaceIsIUnknown), Guid("C8ADBD64-E71E-48a0-A4DE-185C395CD317")]
interface ICapture {
    void GetBuffer(out IntPtr raw, out uint frames, out uint flags, IntPtr position, IntPtr timestamp);
    void ReleaseBuffer(uint frames);
    void GetNextPacketSize(out uint frames);
}

class Spectrum {
    const int N=2048;
    readonly double[][] samples = {new double[N], new double[N]};
    readonly double[] real=new double[N], imag=new double[N], window=new double[N];
    readonly int[] reverse=new int[N], band=new int[N/2];
    readonly byte[] values=new byte[128];
    int at=0;
    Spectrum(int rate) {
        for(int i=0;i<N;i++){
            int r=0;
            for(int j=1;j<N;j*=2) r=r*2+((i&j)==0?0:1);
            reverse[i]=r;
            window[i]=0.5-0.5*Math.Cos(2*Math.PI*i/N);
            if(i<N/2) band[i]=Math.Min(63,(int)(Math.Log(1+i*(double)rate/N/170)*64/Math.Log(1+16000.0/170)));
        }
    }
    void Transform(int ch) {
        for(int i=0;i<N;i++) {
            real[reverse[i]]=samples[ch][(at+i)%N]*window[i];
            imag[i]=0;
        }
        for(int step=1;step<N;step*=2) {
            double c=Math.Cos(Math.PI/step),s=-Math.Sin(Math.PI/step);
            double a=1,b=0;
            for(int j=0;j<step;j++) {
                for(int l=j;l<N;l+=step*2) {
                    int r=l+step;
                    double x=real[r]*a-imag[r]*b,y=real[r]*b+imag[r]*a;
                    real[r]=real[l]-x; imag[r]=imag[l]-y;
                    real[l]+=x; imag[l]+=y;
                }
                double t=a*c-b*s; b=a*s+b*c; a=t;
            }
        }
        for(int i=1;i<N/2;i++) {
            int k=ch*64+band[i];
            double amplitude=Math.Sqrt(real[i]*real[i]+imag[i]*imag[i])*4/N;
            values[k]=Math.Max(values[k],(byte)Math.Min(255,Math.Round(Math.Sqrt(amplitude)*420)));
        }
    }
    static IDevice Default(IDevices devices) {
        IDevice d; devices.GetDefaultAudioEndpoint(0,0,out d); return d;
    }
    static void Main(string[] args) {
        try {
            if(args.Length>0 && args[0]=="media") {
#if MEDIA
                MediaInfo.Run();
#endif
                return;
            }
            if(args.Length>0 && args[0]=="control") {
#if MEDIA
                Environment.ExitCode = MediaInfo.Control(args.Length>1 ? args[1] : "");
#endif
                return;
            }
            var devices=(IDevices)new DeviceEnumerator();
            var device=Default(devices);
            string id; device.GetId(out id);
            Guid g=typeof(IAudioClient).GUID;
            object obj;
            device.Activate(ref g,23,IntPtr.Zero,out obj);
            var client=(IAudioClient)obj;
            IntPtr format;
            client.GetMixFormat(out format);
            int kind=(ushort)Marshal.ReadInt16(format), channels=Marshal.ReadInt16(format,2),
                rate=Marshal.ReadInt32(format,4), stride=Marshal.ReadInt16(format,12), bits=Marshal.ReadInt16(format,14);
            if(kind==65534)kind=Marshal.ReadInt16(format,24);
            if(channels<1 || !((kind==3 && bits==32)||(kind==1 && bits==16))) throw new NotSupportedException("Unsupported mix format");
            client.Initialize(0,0x20000,1000000,0,format,IntPtr.Zero);
            Marshal.FreeCoTaskMem(format);
            g=typeof(ICapture).GUID; client.GetService(ref g,out obj);
            var input=(ICapture)obj;
            try { new Spectrum(rate).Pump(devices,id,client,input,channels,stride,bits); }
            finally { client.Stop(); }
        } catch(IOException) { } catch(Exception e) { Console.Error.WriteLine(e.Message); Environment.ExitCode=1; }
    }
    void Pump(IDevices devices,string id,IAudioClient client,ICapture input,int channels,int stride,int bits) {
        var clock=Stopwatch.StartNew();
        var output=Console.OpenStandardOutput();
        byte[] buffer=new byte[0];
        long last=0,check=0,received=0;
        client.Start();
        while(true){
            uint n;
            while(true) {
                input.GetNextPacketSize(out n);
                if(n==0)break;
                IntPtr data; uint flags;
                input.GetBuffer(out data,out n,out flags,IntPtr.Zero,IntPtr.Zero);
                try {
                    int len=checked((int)n*stride);
                    bool silent=(flags&2)!=0;
                    if(buffer.Length<len)buffer=new byte[len];
                    if(!silent)Marshal.Copy(data,buffer,0,len);
                    for(int i=0;i<len;i+=stride) {
                        for(int ch=0;ch<2;ch++) {
                            int pos=i+(channels==1?0:ch*bits/8);
                            samples[ch][at]=silent?0:bits==32?BitConverter.ToSingle(buffer,pos):BitConverter.ToInt16(buffer,pos)/32768.0;
                        }
                        at=(at+1)%N;
                    }
                    received=clock.ElapsedMilliseconds;
                } finally { input.ReleaseBuffer(n); }
            }
            long now=clock.ElapsedMilliseconds;
            if(now-last>=33) {
                last=now;
                Array.Clear(values,0,128);
                if(now-received<65) { Transform(0); Transform(1); }
                output.Write(values,0,128); output.Flush();
            }
            if(now-check>3000){
                check=now;
                var d=Default(devices); string current; d.GetId(out current);
                Marshal.ReleaseComObject(d);
                if(current!=id)return; // Bridge reconnects to the newly selected device.
            }
            Thread.Sleep(8);
        }
    }
}
