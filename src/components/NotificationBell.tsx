import { useCallback, useEffect, useRef, useState } from "react";
import { Icon } from "../shared";
import { formatDateTime } from "../lib/types";

/** One line in a notification list (admin header and customer header). */
export type Notice = {
  id: string;
  at: string;
  icon: string;
  tone: "new" | "good" | "bad" | "info";
  title: string;
  text: string;
  /** Opens this order when clicked… */
  orderId?: string;
  /** …or this admin section. */
  section?: string;
};

const time = (iso: string) => new Date(iso).getTime();

export const timeAgo = (iso: string) => {
  const minutes = Math.max(0, Math.round((Date.now() - time(iso)) / 60000));
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  return formatDateTime(iso);
};

function readSeen(key: string) {
  try {
    return Number(localStorage.getItem(key)) || 0;
  } catch {
    return 0;
  }
}

/**
 * Bell with an unread count and a dropdown list. "Unread" means newer than the last time this
 * person opened the list on this device (kept in localStorage under `seenKey`).
 */
export function NotificationBell({
  notices,
  seenKey,
  onPick,
  subtitle,
  emptyText,
  footer,
}: {
  notices: Notice[];
  seenKey: string;
  onPick: (notice: Notice) => void;
  /** Small text next to the panel title, e.g. "Last 7 days". */
  subtitle: string;
  /** Shown under "You're all caught up" when there is nothing to list. */
  emptyText: string;
  /** Link-style button at the bottom of the panel. */
  footer?: { label: string; onClick: () => void };
}) {
  const [open, setOpen] = useState(false);
  const [seenAt, setSeenAt] = useState(() => readSeen(seenKey));
  // Items newer than this stay highlighted while the list is open, even though opening marks them read.
  const [freshSince, setFreshSince] = useState(seenAt);
  const wrap = useRef<HTMLDivElement>(null);
  const unread = notices.filter((n) => time(n.at) > seenAt).length;

  const markSeen = useCallback(() => {
    const now = Date.now();
    setSeenAt(now);
    try {
      localStorage.setItem(seenKey, String(now));
    } catch {
      // private mode etc.: unread counts just won't survive a reload
    }
  }, [seenKey]);

  const close = useCallback(() => {
    setOpen(false);
    markSeen();
  }, [markSeen]);

  const toggle = () => {
    if (open) return close();
    setFreshSince(seenAt);
    markSeen();
    setOpen(true);
  };

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!wrap.current?.contains(e.target as Node)) close();
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close();
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open, close]);

  return (
    <div className="notif-wrap" ref={wrap}>
      <button
        className="notif-bell"
        aria-label={unread ? `Notifications, ${unread} new` : "Notifications"}
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={toggle}
      >
        <Icon name="bell" />
        {unread > 0 && <span>{unread > 9 ? "9+" : unread}</span>}
      </button>
      {open && (
        <section className="notif-panel" role="dialog" aria-label="Notifications">
          <div className="notif-head">
            <strong>Notifications</strong>
            <small>{subtitle}</small>
          </div>
          {notices.length === 0 ? (
            <div className="notif-empty">
              <Icon name="bell" size={28} />
              <strong>You're all caught up</strong>
              <p>{emptyText}</p>
            </div>
          ) : (
            <ul className="notif-list">
              {notices.map((n) => (
                <li key={n.id}>
                  <button
                    className={time(n.at) > freshSince ? "fresh" : ""}
                    onClick={() => {
                      close();
                      onPick(n);
                    }}
                  >
                    <span className={`notif-icon ${n.tone}`}>
                      <Icon name={n.icon} size={17} />
                    </span>
                    <span className="notif-text">
                      <strong>{n.title}</strong>
                      <small>{n.text}</small>
                      <time dateTime={n.at}>{timeAgo(n.at)}</time>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {footer && (
            <button
              className="notif-foot"
              onClick={() => {
                close();
                footer.onClick();
              }}
            >
              {footer.label}
            </button>
          )}
        </section>
      )}
    </div>
  );
}
