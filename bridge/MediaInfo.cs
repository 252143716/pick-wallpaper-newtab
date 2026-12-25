// Optional, explicitly enabled per wallpaper / music widget.
// Supports Windows SMTC media info stream ("media") and transport control ("control playpause|next|prev").
using System;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using Windows.Media.Control;

static class MediaInfo {
    static T Wait<T>(Windows.Foundation.IAsyncOperation<T> operation) {
        while(operation.Status==Windows.Foundation.AsyncStatus.Started) Thread.Sleep(20);
        return operation.GetResults();
    }

    static GlobalSystemMediaTransportControlsSession ResolveSession(GlobalSystemMediaTransportControlsSessionManager manager) {
        var current = manager.GetCurrentSession();
        if (current != null) return current;
        var all = manager.GetSessions();
        if (all != null && all.Count > 0) return all[0];
        return null;
    }

    public static int Control(string cmd) {
        Console.OutputEncoding = new UTF8Encoding(false);
        var json = new JavaScriptSerializer();
        var action = (cmd ?? "").Trim().ToLowerInvariant();
        if (action != "playpause" && action != "next" && action != "prev") {
            Console.WriteLine(json.Serialize(new { ok = false, error = "invalid control action" }));
            return 2;
        }
        try {
            var manager = Wait(GlobalSystemMediaTransportControlsSessionManager.RequestAsync());
            var session = ResolveSession(manager);
            if (session == null) {
                Console.WriteLine(json.Serialize(new { ok = false, action, applied = false, error = "no active media session" }));
                return 0;
            }
            bool applied = false;
            if (action == "playpause") applied = Wait(session.TryTogglePlayPauseAsync());
            else if (action == "next") applied = Wait(session.TrySkipNextAsync());
            else if (action == "prev") applied = Wait(session.TrySkipPreviousAsync());
            Console.WriteLine(json.Serialize(new { ok = true, action, applied }));
            return 0;
        } catch (Exception ex) {
            Console.WriteLine(json.Serialize(new { ok = false, action, applied = false, error = ex.Message }));
            return 1;
        }
    }

    public static void Run() {
        Console.OutputEncoding=new UTF8Encoding(false);
        var manager=Wait(GlobalSystemMediaTransportControlsSessionManager.RequestAsync());
        var json=new JavaScriptSerializer();
        while(true) {
            var s=manager.GetCurrentSession();
            try {
                if(s==null) Console.WriteLine("{\"hasMedia\":false}");
                else {
                    var p=Wait(s.TryGetMediaPropertiesAsync());
                    var t=s.GetTimelineProperties();
                    var state=s.GetPlaybackInfo().PlaybackStatus;
                    bool play=state==GlobalSystemMediaTransportControlsSessionPlaybackStatus.Playing;
                    double duration=Math.Max(0,(t.EndTime-t.StartTime).TotalSeconds);
                    double position=(t.Position-t.StartTime).TotalSeconds;
                    if(play) position+=Math.Max(0,(DateTimeOffset.UtcNow-t.LastUpdatedTime).TotalSeconds);
                    Console.WriteLine(json.Serialize(new {
                        hasMedia=true, title=p.Title, artist=p.Artist, album=p.AlbumTitle, albumArtist=p.AlbumArtist,
                        state=play?1:state==GlobalSystemMediaTransportControlsSessionPlaybackStatus.Paused?2:0,
                        position=Math.Max(0,Math.Min(duration,position)), duration
                    }));
                }
            } catch (System.Runtime.InteropServices.COMException) { Console.WriteLine("{\"hasMedia\":false}"); }
            Thread.Sleep(1000);
        }
    }
}
