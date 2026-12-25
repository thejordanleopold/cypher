"use client";

import { useEffect } from "react";
import { useCypher } from "@/state/store";
import { getEngine } from "@/audio/engine";

export function VisibilityHandler() {
  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === "visible") {
        // Retry a suspended audio graph without reopening the microphone.
        void getEngine().start().catch(() => {});
        return;
      }

      const state = useCypher.getState();
      // An app switch is not a navigation. Leave both capture and its
      // backing transport running, but never start a new take while hidden.
      if (state.isMultiRecording || state.recordingTrackId !== null) return;
      if (state.isStartingRecording) state.stop();
      else if (state.isPlaying) state.pause();
    };

    // Navigation (including entry into the back/forward cache) can freeze
    // the document. Finalize even if visibilitychange has already fired.
    const onPageHide = () => {
      const state = useCypher.getState();
      if (state.isMultiRecording) void state.stopArmedRecording();
      else if (state.recordingTrackId !== null) void state.stopRecording();
      else if (state.isStartingRecording) state.stop();
      else if (state.isPlaying) state.pause();
    };

    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", onPageHide);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", onPageHide);
    };
  }, []);

  return null;
}
