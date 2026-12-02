// Harbor & Pine mark: a single pine sprig, drawn with strokes so it stays crisp from 16 px upward. Decorative (the wordmark carries the name).
export default function BrandMark({ className = "h-7 w-7" }: { className?: string }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 32 32" className={className} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
      <path d="M16 3.5v25" />
      <path d="M16 8.5c-3-.4-5.4-2-6.6-4.2M16 8.5c3-.4 5.4-2 6.6-4.2" />
      <path d="M16 14c-3.8-.4-6.8-2.4-8.4-5.4M16 14c3.8-.4 6.8-2.4 8.4-5.4" />
      <path d="M16 20c-4.6-.4-8.2-2.8-10-6.4M16 20c4.6-.4 8.2-2.8 10-6.4" />
      <path d="M16 26c-3-.2-5.4-1.4-7-3.6M16 26c3-.2 5.4-1.4 7-3.6" />
    </svg>
  );
}
