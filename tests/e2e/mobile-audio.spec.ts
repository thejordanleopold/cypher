import { expect, test } from "@playwright/test";

type MobileAudioTestWindow = Window & {
  __mobileCaptureContext?: AudioContext;
  __mobileCaptureOscillator?: OscillatorNode;
  __mobileGain?: GainNode;
  __mobileMic?: MediaStreamTrack;
};

async function installSyntheticMic(page: import("@playwright/test").Page) {
  return page.evaluate(async () => {
    const testWindow = window as MobileAudioTestWindow;
    // Use the platform's native graph rate. Mobile Bluetooth routes can be
    // 16–24 kHz; forcing a desktop rate would test a conversion the app must
    // deliberately avoid rather than the device path it actually receives.
    const context = new AudioContext();
    await context.resume();
    const destination = context.createMediaStreamDestination();
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    oscillator.frequency.value = 440;
    gain.gain.value = 0;
    oscillator.connect(gain).connect(destination);
    oscillator.start();
    testWindow.__mobileCaptureContext = context;
    testWindow.__mobileCaptureOscillator = oscillator;
    testWindow.__mobileGain = gain;
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
      configurable: true,
      value: async () => {
        const stream = destination.stream.clone();
        testWindow.__mobileMic = stream.getAudioTracks()[0];
        return stream;
      },
    });
    return context.sampleRate;
  });
}

interface SavedRecording {
  audioKey: string;
  dataBytes: number;
  sampleRate: number;
  audibleFrames: number;
}

async function readRecording(page: import("@playwright/test").Page) {
  return page.evaluate(
    () =>
      new Promise<SavedRecording | null>(
        (resolve, reject) => {
          const open = indexedDB.open("cypher", 2);
          open.onerror = () => reject(open.error);
          open.onsuccess = () => {
            const db = open.result;
            const meta = db
              .transaction("meta", "readonly")
              .objectStore("meta")
              .get("currentProjectId");
            meta.onerror = () => reject(meta.error);
            meta.onsuccess = () => {
              const project = db
                .transaction("projects", "readonly")
                .objectStore("projects")
                .get(meta.result);
              project.onerror = () => reject(project.error);
              project.onsuccess = () => {
                const track = (
                  project.result as {
                    tracks?: Array<{
                      audioKey?: string | null;
                      fileName?: string | null;
                    }>;
                  }
                )?.tracks?.find(
                  (candidate) =>
                    candidate.fileName === "Recording" && candidate.audioKey,
                );
                if (!track?.audioKey) {
                  db.close();
                  resolve(null);
                  return;
                }
                const audioKey = track.audioKey;
                const audio = db
                  .transaction("audio", "readonly")
                  .objectStore("audio")
                  .get(track.audioKey);
                audio.onerror = () => reject(audio.error);
                audio.onsuccess = () => {
                  const stored = audio.result;
                  db.close();
                  if (!(stored instanceof ArrayBuffer) || stored.byteLength < 44) {
                    resolve(null);
                    return;
                  }
                  const view = new DataView(stored);
                  const frameBytes = view.getUint16(32, true);
                  let audibleFrames = 0;
                  for (let i = 44; frameBytes && i < stored.byteLength; i += frameBytes) {
                    if (Math.abs(view.getInt16(i, true)) > 500) audibleFrames++;
                  }
                  resolve({
                    audioKey,
                    audibleFrames,
                    dataBytes: view.getUint32(40, true),
                    sampleRate: view.getUint32(24, true),
                  });
                };
              };
            };
          };
        },
      ),
  );
}

async function ensureFirstAudioTrackArmed(
  page: import("@playwright/test").Page,
) {
  const arm = page.getByRole("button", { name: "Arm for recording" }).first();
  if ((await arm.getAttribute("aria-pressed")) !== "true") await arm.click();
}

test("mobile PWA records native-rate audio across an app switch", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Start Demo" })).toBeVisible({
    timeout: 15_000,
  });
  await expect(
    page.getByRole("group", { name: "Workspace view" }),
  ).toBeHidden();
  await expect(
    page.getByRole("heading", { name: "Arrangement" }),
  ).toBeHidden();
  await expect(
    page.getByRole("button", { name: "Switch to mixer view" }),
  ).toBeVisible();

  const platform = await page.evaluate(async () => {
    const manifest = await fetch("./manifest.webmanifest");
    const worklet = await fetch("./worklets/pcm-recorder.js");
    const worker = await fetch("./workers/pcm-spooler.js");
    const visibleButtonWidths = Array.from(
      document.querySelectorAll("button"),
      (button) => button.getBoundingClientRect(),
    )
      .filter((rect) => rect.width > 0 && rect.height > 0)
      .map((rect) => rect.width);
    const smallestButton = Math.min(...visibleButtonWidths);
    return {
      bodyOverflow: document.body.scrollWidth - window.innerWidth,
      manifest: manifest.ok,
      manifestType: manifest.headers.get("content-type") ?? "",
      smallestButton,
      worker: worker.ok,
      worklet: worklet.ok,
    };
  });
  expect(platform.bodyOverflow).toBeLessThanOrEqual(1);
  expect(platform.smallestButton).toBeGreaterThanOrEqual(36);
  expect(platform.manifest).toBe(true);
  expect(platform.manifestType).toContain("application/manifest+json");
  expect(platform.worker).toBe(true);
  expect(platform.worklet).toBe(true);

  await page.getByRole("button", { name: "Start Demo" }).click();
  await expect(page.getByRole("button", { name: "Exit Demo" })).toBeVisible({
    timeout: 30_000,
  });
  const nativeRate = await installSyntheticMic(page);

  await ensureFirstAudioTrackArmed(page);
  await page.getByRole("button", { name: "Play and record" }).click();
  await expect(page.getByRole("dialog", { name: /Recording/ })).toBeVisible({
    timeout: 15_000,
  });
  // Only send a tone during the simulated app switch. A running timer or
  // a WAV containing just the foreground portions must not pass this test.
  await page.waitForTimeout(300);
  await page.evaluate(() => {
    const mic = window as MobileAudioTestWindow;
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      value: "hidden",
    });
    Object.defineProperty(document, "hidden", { configurable: true, value: true });
    document.dispatchEvent(new Event("visibilitychange"));
    mic.__mobileGain!.gain.value = 0.2;
  });
  await page.waitForTimeout(1000);
  await page.evaluate(() => {
    const mic = window as MobileAudioTestWindow;
    mic.__mobileGain!.gain.value = 0;
    Reflect.deleteProperty(document, "visibilityState");
    Reflect.deleteProperty(document, "hidden");
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect(page.getByRole("dialog", { name: /Recording/ })).toBeVisible();
  await page.evaluate(() =>
    (window as MobileAudioTestWindow).__mobileMic!.dispatchEvent(new Event("mute")),
  );
  await expect(page.getByText(/Audio input interrupted/)).toBeVisible();
  await page.evaluate(() =>
    (window as MobileAudioTestWindow).__mobileMic!.dispatchEvent(new Event("unmute")),
  );
  await expect(page.getByText(/Audio input resumed/)).toBeVisible();
  await page.getByRole("button", { name: "Stop Now", exact: true }).click();
  await expect(page.getByRole("dialog", { name: /Recording/ })).toHaveCount(0, {
    timeout: 20_000,
  });

  await expect
    .poll(() => readRecording(page), { timeout: 15_000 })
    .not.toBeNull();
  const recording = await readRecording(page);
  expect(recording?.sampleRate).toBe(nativeRate);
  expect(recording?.audibleFrames ?? 0).toBeGreaterThan(nativeRate * 0.4);

  // Unlike a visibility change, pagehide signals navigation away.
  await ensureFirstAudioTrackArmed(page);
  await page.getByRole("button", { name: "Play and record" }).click();
  await expect(page.getByRole("dialog", { name: /Recording/ })).toBeVisible({
    timeout: 15_000,
  });
  await page.waitForTimeout(600);
  await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
  await expect(page.getByRole("dialog", { name: /Recording/ })).toHaveCount(0, {
    timeout: 20_000,
  });
  const nextTake = await readRecording(page);
  expect(nextTake?.audioKey).not.toBe(recording?.audioKey);
  expect(nextTake?.dataBytes ?? 0).toBeGreaterThan(1_000);

  await page.evaluate(async () => {
    const testWindow = window as MobileAudioTestWindow;
    testWindow.__mobileCaptureOscillator?.stop();
    await testWindow.__mobileCaptureContext?.close();
  });
});
