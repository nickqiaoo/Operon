/**
 * The transcript of the YouTube video a tab shows.
 *
 * Read from the page's own transcript panel. The caption files the player loads
 * would be the obvious source, but they come back empty unless the player asked
 * for them itself, and asking through the player changes what the user sees. The
 * panel loads the whole transcript at once, and also works where playing needs a
 * sign-in.
 */
import type { Tab } from "./index.ts";
import { cdp } from "./internals.ts";

export interface YouTubeTranscript {
  title: string;
  lines: Array<{ time: string; text: string }>;
}

export interface YouTubeLoginRequired {
  status: "login_required";
  message: string;
}

/** The video a URL shows. Throws for anything but a watch page. */
export function youTubeVideoId(url: string): string {
  const parsed = URL.canParse(url) ? new URL(url) : undefined;
  const id = parsed?.searchParams.get("v");
  if (
    parsed?.protocol !== "https:"
    || !["youtube.com", "www.youtube.com"].includes(parsed.hostname)
    || parsed.pathname !== "/watch"
    || !id
  ) {
    throw new Error("exportYouTubeTranscript needs a tab that shows https://www.youtube.com/watch?v=…");
  }
  return id;
}

/** Text rather than a function, so that no build step changes what is sent. */
const readTranscript = (videoId: string): string => `(async () => {
  const videoId = ${JSON.stringify(videoId)};
  const until = async (read, limit) => {
    for (const started = Date.now(); ; await new Promise((resolve) => setTimeout(resolve, 200))) {
      const value = read();
      if (value) return value;
      if (Date.now() - started > limit) return undefined;
    }
  };
  // Going from one video to the next keeps the page and replaces its contents.
  const showsVideo = () => document.querySelector("ytd-watch-flexy")?.getAttribute("video-id") === videoId;
  if (!await until(showsVideo, 10000)) return { error: "The video page has not finished loading. Try again." };

  const segments = () => [...document.querySelectorAll("ytd-transcript-segment-renderer, transcript-segment-view-model")];
  const textOf = (element) => (element?.textContent ?? "").replace(/\\s+/g, " ").trim();
  let opened = false;
  if (segments().length === 0) {
    const open = await until(() => document.querySelector("ytd-video-description-transcript-section-renderer button"), 5000);
    if (!open) {
      const playability = document.getElementById("movie_player")?.getPlayerResponse?.()?.playabilityStatus;
      return playability?.status === "LOGIN_REQUIRED"
        ? { login: textOf({ textContent: playability.reason }) || "YouTube asks for a sign-in to show this video." }
        : { error: "This video has no transcript." };
    }
    open.click();
    opened = true;
  }
  const found = await until(() => segments().length > 0 && segments(), 15000);
  if (!found) return { error: "The transcript did not load. Try again." };
  const lines = found.map((segment) => ({
    time: textOf(segment.querySelector(".ytwTranscriptSegmentViewModelTimestamp, .segment-timestamp")),
    text: textOf(segment.querySelector("[role=text], .segment-text")),
  })).filter(({ text }) => text !== "");
  if (opened) {
    found[0].closest("ytd-engagement-panel-section-list-renderer")?.querySelector("#visibility-button button")?.click();
  }
  if (lines.length === 0) return { error: "The transcript could not be read; YouTube may have changed its page." };
  return { title: document.title.replace(/ - YouTube$/, ""), lines };
})()`;

export async function youTubeTranscript(tab: Tab, videoId: string): Promise<YouTubeTranscript | YouTubeLoginRequired> {
  const reply = await cdp<{
    result?: { value?: Partial<YouTubeTranscript> & { error?: string; login?: string } };
    exceptionDetails?: { exception?: { description?: string }; text?: string };
  }>(tab, "Runtime.evaluate", {
    expression: readTranscript(videoId),
    returnByValue: true,
    awaitPromise: true,
  });
  const failure = reply.exceptionDetails;
  if (failure != null) {
    throw new Error(`The transcript could not be read: ${failure.exception?.description ?? failure.text ?? "unknown error"}`);
  }
  const { title, lines, error, login } = reply.result?.value ?? {};
  if (login != null) return { status: "login_required", message: login };
  if (error != null || title == null || lines == null) throw new Error(error ?? "The transcript could not be read.");
  return { title, lines };
}

/** As a text file: what it is of, then a line per segment. */
export function renderTranscript({ title, lines }: YouTubeTranscript, url: string): string {
  return `${title}\n${url}\n\n${lines.map(({ time, text }) => (time === "" ? text : `[${time}] ${text}`)).join("\n")}\n`;
}
