import { notFound } from "next/navigation";

// The default 404 page is prerendered, so it carries no CSP nonce. Matching here renders the
// request-time layout instead; TabShell draws the "Page not found" view.
export default function UnmatchedRoute() {
  notFound();
}
