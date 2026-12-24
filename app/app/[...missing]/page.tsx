import { notFound } from "next/navigation";

// Unmatched /app/* paths render the app's own not-found page (app/app/not-found.tsx), inside the app shell, instead
// of the site's. Real routes and the id shells (next.config.ts rewrites) match first.
export default function Missing(): never {
  notFound();
}
