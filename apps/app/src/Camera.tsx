import { CameraOff, ImageUp, type LucideIcon } from "lucide-react";
import { type ReactNode, type Ref, useEffect, useImperativeHandle, useRef, useState } from "react";
import { shrink, toJpeg } from "./image";
import { Button, ErrorNotice } from "./ui";

/** Opens the device camera on phones and tablets, and a file picker on desktops. */
export function PhotoButton({ onPhoto, children, icon = ImageUp, busy, maxSide = 2400, square, camera = true, kind = "soft" }: {
  onPhoto: (photo: Blob) => void; children: ReactNode; icon?: LucideIcon; busy?: boolean; maxSide?: number; square?: boolean; camera?: boolean; kind?: "soft" | "plain";
}) {
  const input = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<Error | null>(null);
  return (
    <>
      <Button kind={kind} icon={icon} busy={busy} onClick={() => input.current!.click()}>{children}</Button>
      <input ref={input} hidden type="file" accept="image/*" capture={camera ? "environment" : undefined} onChange={async (e) => {
        const file = e.target.files?.[0];
        e.target.value = "";
        if (!file) return;
        try { setError(null); onPhoto(await shrink(file, maxSide, square)); } catch (x) { setError(x as Error); }
      }} />
      <ErrorNotice error={error} />
    </>
  );
}

export interface Viewfinder { capture: () => Promise<Blob | null> }

/** Live preview. Without a camera, permission or https it says so, and uploading still works. */
export function LiveCamera({ ref, onReady }: { ref: Ref<Viewfinder>; onReady: (ready: boolean) => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [blocked, setBlocked] = useState(false);
  useEffect(() => {
    let stream: MediaStream | null = null;
    let gone = false;
    (async () => {
      try {
        const s = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment", width: { ideal: 2560 }, height: { ideal: 1440 } } });
        if (gone) return s.getTracks().forEach((t) => t.stop());
        stream = s;
        video.current!.srcObject = s;
        await video.current!.play();
        onReady(true);
      } catch { if (!gone) { setBlocked(true); onReady(false); } }
    })();
    return () => { gone = true; stream?.getTracks().forEach((t) => t.stop()); };
  }, [onReady]);
  useImperativeHandle(ref, () => ({
    capture: async () => {
      const v = video.current;
      if (!v?.videoWidth) return null;
      const canvas = Object.assign(document.createElement("canvas"), { width: v.videoWidth, height: v.videoHeight });
      canvas.getContext("2d")!.drawImage(v, 0, 0);
      return toJpeg(canvas);
    },
  }));
  return (
    <div className="finder">
      {blocked ? <p><CameraOff size={28} />No live camera here. Upload a photo of the receipt instead.</p> : <video ref={video} playsInline muted />}
      <i /><i /><i /><i />
    </div>
  );
}
