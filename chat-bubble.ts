import {
  type Component,
  hyperlink,
  stripTerminalSequences,
  truncateToWidth,
  visibleWidth,
  wrapTextWithAnsi,
} from "@earendil-works/pi-tui";

const ESC = "\x1b";
const RESET = `${ESC}[0m`;

export type ChatDirection = "incoming" | "outgoing";

export interface ChatIdentity {
  sessionId: string;
  sessionName?: string;
  pid: number;
}

// The name a dial label shows for a session.
function dialName(identity: Pick<ChatIdentity, "sessionName">): string {
  return identity.sessionName?.trim() || "unnamed session";
}

// A dial label opens with its marker, then the name.
const dialPrefix = (marker: string): string => `${marker} `;

export function renderDialLabel(
  identity: ChatIdentity,
  expanded: boolean,
  marker = "📞",
): string {
  const name = `${dialPrefix(marker)}${dialName(identity)}`;
  return expanded
    ? `${name} (${identity.sessionId}, pid ${identity.pid})`
    : name;
}

interface ChatBubbleTheme {
  getFgAnsi(color: "text"): string;
  getBgAnsi(color: "customMessageBg" | "toolErrorBg"): string;
}

function backgroundToForeground(background: string): string {
  return background === `${ESC}[49m`
    ? `${ESC}[39m`
    : background.replace(new RegExp(`^${ESC}\\[48;`), `${ESC}[38;`);
}

function bubbleColors(options: ChatBubbleOptions) {
  if (options.direction === "incoming") {
    const background = options.theme.getBgAnsi("customMessageBg");
    return {
      foreground: options.theme.getFgAnsi("text"),
      background,
      fill: backgroundToForeground(background),
    };
  }
  if (options.failed) {
    // Light red like a failed tool call, from the theme when available.
    const background =
      options.theme?.getBgAnsi?.("toolErrorBg") ?? "\x1b[48;5;210m";
    return {
      foreground:
        options.theme?.getFgAnsi?.("text") ?? "\x1b[38;2;255;255;255m",
      background,
      fill: backgroundToForeground(background),
    };
  }
  return {
    foreground: "\x1b[38;2;255;255;255m",
    background: "\x1b[44m",
    fill: "\x1b[34m",
  };
}

/**
 * Part of a label to render as an OSC 8 hyperlink. The URL is written to the
 * terminal as given, so it must already be free of control characters.
 */
export interface LabelLink {
  text: string;
  url: string;
  /** Where the text starts in the label, so a marker it repeats is not linked. */
  start: number;
}

/** The link for the name in the dial label rendered with the same marker. */
export function dialLabelLink(
  identity: Pick<ChatIdentity, "sessionName">,
  url: string,
  marker = "📞",
): LabelLink {
  return { text: dialName(identity), url, start: dialPrefix(marker).length };
}

// Links the text where the link says it starts; a label without it there is unchanged.
function linkLabel(label: string, link: LabelLink | undefined): string {
  const text = link ? stripTerminalSequences(link.text) : "";
  if (!link || !text || !label.startsWith(text, link.start)) return label;
  const { start } = link;
  return `${label.slice(0, start)}${hyperlink(text, link.url)}${label.slice(start + text.length)}`;
}

type ChatBubbleOptions = {
  label: string;
  labelLink?: LabelLink;
  body: string;
  styleLabel?: (text: string) => string;
} & (
  | { direction: "incoming"; theme: ChatBubbleTheme }
  | {
      direction: "outgoing";
      theme?: Partial<ChatBubbleTheme>;
      failed?: boolean;
    }
);

// pi-galley's contract: a marked block stays full width, and the measure caps bubbles.
// Both are global symbols, so they do nothing when pi-galley is not installed.
const GALLEY_FULL_WIDTH = Symbol.for("pi-galley.full-width");
const GALLEY_MEASURE = Symbol.for("pi-galley.measure");

function galleyMeasure(): number {
  const read = (globalThis as { [GALLEY_MEASURE]?: () => number })[
    GALLEY_MEASURE
  ];
  return read?.() || Number.POSITIVE_INFINITY;
}

export class ChatBubble implements Component {
  readonly [GALLEY_FULL_WIDTH] = true;
  private readonly options: ChatBubbleOptions;

  constructor(options: ChatBubbleOptions) {
    this.options = options;
  }

  render(width: number): string[] {
    // Keep colored cells out of terminal margins, unless there's no room.
    const gutter = width >= 3 ? " " : "";
    const safeWidth = Math.max(1, width - 2 * gutter.length);
    const align = (line: string): string => {
      if (this.options.direction === "incoming") return `${gutter}${line}`;
      const padding = " ".repeat(Math.max(0, safeWidth - visibleWidth(line)));
      return `${gutter}${padding}${line}${gutter}`;
    };
    const { foreground, background, fill } = bubbleColors(this.options);
    const paint = (line: string): string =>
      `${foreground}${background}${line}${RESET}`;
    const paintFill = (line: string): string => `${fill}${line}${RESET}`;
    if (safeWidth < 5) {
      return wrapTextWithAnsi(
        stripTerminalSequences(this.options.body),
        safeWidth,
      )
        .map((line) =>
          stripTerminalSequences(truncateToWidth(line, safeWidth, "")),
        )
        .map((line) => align(paint(line)));
    }
    const measure = galleyMeasure();
    const bubbleWidth = Math.max(
      4,
      Math.min(safeWidth, Math.floor(width * 0.72), measure),
    );
    const contentWidth = Math.max(1, bubbleWidth - 4);
    const body = stripTerminalSequences(this.options.body);
    const bodyLines = body
      .split("\n")
      .flatMap((line) => wrapTextWithAnsi(line || " ", contentWidth));
    const actualContentWidth = Math.max(1, ...bodyLines.map(visibleWidth));
    const actualBubbleWidth = Math.min(safeWidth, actualContentWidth + 4);
    const labelLines = wrapTextWithAnsi(
      linkLabel(
        stripTerminalSequences(this.options.label),
        this.options.labelLink,
      ),
      Math.min(safeWidth, measure),
    ).map((line) => this.options.styleLabel?.(line) ?? line);
    const top = paintFill(`▗${"▄".repeat(actualBubbleWidth - 2)}▖`);
    const bottom = paintFill(`▝${"▀".repeat(actualBubbleWidth - 2)}▘`);
    const middle = bodyLines.map((line) => {
      const clipped = stripTerminalSequences(
        truncateToWidth(line, actualBubbleWidth - 4, ""),
      );
      return paint(
        `  ${clipped}${" ".repeat(actualBubbleWidth - 4 - visibleWidth(clipped))}  `,
      );
    });

    return [...labelLines, top, ...middle, bottom].map(align);
  }

  invalidate(): void {}
}

const DOTS = [".", "..", "..."];

export class OnDeckIndicator implements Component {
  private count = 0;
  private frame = 0;
  private readonly timer: ReturnType<typeof setInterval>;

  private readonly requestRender: () => void;
  private readonly styleText: (text: string) => string;

  constructor(
    requestRender: () => void,
    intervalMs = 350,
    styleText: (text: string) => string = (text) => text,
  ) {
    this.requestRender = requestRender;
    this.styleText = styleText;
    this.timer = setInterval(() => {
      this.frame = (this.frame + 1) % DOTS.length;
      this.requestRender();
    }, intervalMs);
    this.timer.unref?.();
  }

  setCount(count: number): void {
    this.count = Math.max(0, count);
  }

  render(width: number): string[] {
    if (this.count === 0) return [];
    const handsets = Array.from(
      { length: Math.min(this.count, 5) },
      () => "📞",
    ).join(" ");
    const overflow = this.count > 5 ? ` +${this.count - 5}` : "";
    const line = `${handsets}${overflow} ${DOTS[this.frame]}`;
    return [this.styleText(truncateToWidth(line, Math.max(1, width), ""))];
  }

  invalidate(): void {}

  dispose(): void {
    clearInterval(this.timer);
  }
}
