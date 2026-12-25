"use client";

import { useEffect } from "react";
import { useCypher } from "@/state/store";

/** Prevent auto-sleep in the foreground. Hidden pages lose their screen lock. */
export function WakeLockHandler() {
  const wantLock = useCypher(
    (s) =>
      s.isMultiRecording ||
      s.recordingTrackId !== null ||
      s.isFinalizingRecording ||
      s.isPlaying,
  );

  useEffect(() => {
    if (!wantLock || !("wakeLock" in navigator)) return;

    let sentinel: WakeLockSentinel | null = null;
    let cancelled = false;
    let pending = false;

    const acquire = async () => {
      if (document.hidden || pending || (sentinel && !sentinel.released)) return;
      pending = true;
      try {
        const lock = await navigator.wakeLock.request("screen");
        if (cancelled || document.hidden) await lock.release();
        else sentinel = lock;
      } catch {
        // Screen locks are optional and may be denied in power-saving mode.
      } finally {
        pending = false;
      }
    };

    void acquire();
    // Keep listening after automatic release so returning mid-take restores it.
    document.addEventListener("visibilitychange", acquire);
    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", acquire);
      void sentinel?.release().catch(() => {});
    };
  }, [wantLock]);

  return null;
}
