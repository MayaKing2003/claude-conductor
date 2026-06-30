interface Props {
  connected: boolean;
  claudeOk: boolean;
}

/**
 * Wiring/plug motif for connection status: a cable + plug + socket.
 * Connected → the plug is seated in the socket (joined); otherwise there's a gap.
 */
export function ConnectionSymbol({ connected, claudeOk }: Props) {
  const ok = connected && claudeOk;
  const label = !connected ? "disconnected" : claudeOk ? "connected" : "Claude unavailable";
  const title = !connected
    ? "Not connected to the Conductor server"
    : claudeOk
      ? "Claude is reachable"
      : "Claude unavailable — log in to Claude Code";

  // Plugged: prong reaches the socket; unplugged: a gap before the socket.
  const prongEnd = ok ? 13 : 11.5;
  const socketX = ok ? 13 : 15.5;

  return (
    <span className={`conn ${ok ? "ok" : "bad"}`} title={title}>
      <svg width="24" height="14" viewBox="0 0 24 14" aria-hidden="true">
        {/* left cable + plug body */}
        <line x1="0" y1="7" x2="5" y2="7" />
        <rect x="5" y="3" width="4" height="8" rx="1.2" />
        {/* prongs */}
        <line x1="9" y1="5" x2={prongEnd} y2="5" />
        <line x1="9" y1="9" x2={prongEnd} y2="9" />
        {/* right socket + cable */}
        <rect x={socketX} y="3" width="4" height="8" rx="1.2" />
        <line x1={socketX + 4} y1="7" x2="24" y2="7" />
      </svg>
      <span className="conn-label">{label}</span>
    </span>
  );
}
