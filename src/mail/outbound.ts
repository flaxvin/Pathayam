/**
 * SEC-P4 · Mail the app sends to a member.
 *
 * Pathayam receives mail (src/mx) but has no transport of its own for sending
 * it, so a sender is handed to the app (`AppDeps.mail`). With none, anything
 * that would be emailed is skipped, and the caller says so where it matters
 * (the security log, for the household erasure notice). Every message is
 * plain text with no figure from the ledger in it.
 */

export interface OutboundMessage {
  to: string;
  subject: string;
  text: string;
}

export interface MailSender {
  send(message: OutboundMessage): Promise<void>;
}

/**
 * Send each message, never throwing: one member's bad address must not stop
 * the others hearing. Returns how many were accepted by the sender; with no
 * sender, null.
 */
export async function sendAll(sender: MailSender | null | undefined, messages: OutboundMessage[]): Promise<number | null> {
  if (!sender) return null;
  const results = await Promise.allSettled(messages.map((m) => sender.send(m)));
  return results.filter((r) => r.status === "fulfilled").length;
}
