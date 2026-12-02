import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Harbor & Pine Ops Assistant",
  description: "Grounded answers from Harbor & Pine Stays SOPs",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className="h-full antialiased">
      <body className="min-h-full flex flex-col bg-[var(--ivory)] text-[var(--ink)]">{children}</body>
    </html>
  );
}
