// Central, typed access to environment variables. Throws early with a clear message.
function required(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Missing environment variable ${name}`);
  return v;
}

export const publicEnv = {
  supabaseUrl: () => required("NEXT_PUBLIC_SUPABASE_URL"),
  supabasePublishableKey: () => required("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY"),
};

export type AppEnv = "development" | "eval" | "production";
export function appEnv(): AppEnv {
  const v = process.env.APP_ENV ?? "development";
  if (v !== "development" && v !== "eval" && v !== "production") {
    throw new Error(`Invalid APP_ENV ${v}`);
  }
  return v;
}

export { required as requiredEnv };
