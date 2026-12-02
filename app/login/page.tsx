import { Suspense } from "react";
import BrandMark from "@/components/BrandMark";
import Atmosphere from "@/components/atmosphere/Atmosphere";
import LoginForm from "./login-form";

export default function LoginPage() {
  return (
    <main className="hp-shell-login relative isolate flex min-h-dvh flex-1 overflow-hidden">
      <Atmosphere id="canopy" className="-z-10" />
      <div className="relative mx-auto grid w-full max-w-6xl flex-1 items-center gap-10 px-6 py-12 md:grid-cols-[1.15fr_0.85fr] md:gap-16 md:px-10">
        <section className="hp-reveal">
          <div className="flex items-center gap-3 text-[var(--sun)]">
            <BrandMark className="h-9 w-9" />
            <span className="text-xs font-semibold uppercase tracking-[0.28em]">Harbor &amp; Pine Stays</span>
          </div>
          <h1 className="mt-6 text-[clamp(2.5rem,6vw,4.25rem)] leading-[1.04] text-[var(--on-dark)]">Operations assistant</h1>
          <div className="mt-6 h-px w-24 bg-[var(--brass-m)]" />
          <p className="mt-6 max-w-md text-[17px] leading-relaxed text-[var(--on-dark-mid)]">
            Answers for the team, drawn only from the company SOPs. Every statement carries its source, and where two SOPs disagree you are shown both.
          </p>
        </section>
        <section className="hp-rise">
          <div className="hp-parchment rounded-2xl p-7 shadow-[0_30px_70px_-30px_rgba(0,0,0,0.7)] md:p-8">
            <h2 className="text-2xl text-[var(--ink-g)]">Sign in</h2>
            <p className="mt-1 text-sm text-[#4d5c4b]">Use your team account.</p>
            <div className="mt-6">
              <Suspense>
                <LoginForm />
              </Suspense>
            </div>
          </div>
          <p className="mt-5 text-center text-sm text-[var(--on-dark-low)]">Accounts are set up by your manager.</p>
        </section>
      </div>
    </main>
  );
}
