export interface LiveEnvironment {
  mode: "live";
  clientId: string;
  clientSecret: string;
  method?: string;
  declinedMethod?: string;
}

export type TestEnvironment = LiveEnvironment | { mode: "stand-in" };

/**
 * Decides whether the suite runs against PayPal's sandbox or the stand-in. Both
 * credentials mean the sandbox and neither means the stand-in; one alone is a
 * mistake that would otherwise test the stand-in in the sandbox's name.
 */
export function ResolveEnvironment(
  env: Record<string, string | undefined>,
): TestEnvironment {
  const clientId = env.PAYPAL_CLIENT_ID;
  const clientSecret = env.PAYPAL_CLIENT_SECRET;
  if (!clientId && !clientSecret) return { mode: "stand-in" };
  if (!clientId || !clientSecret) {
    throw new Error(
      "Set both PAYPAL_CLIENT_ID and PAYPAL_CLIENT_SECRET to run against the sandbox, or neither to run against the stand-in",
    );
  }
  return {
    mode: "live",
    clientId,
    clientSecret,
    method: env.PAYPAL_TEST_METHOD || undefined,
    declinedMethod: env.PAYPAL_TEST_METHOD_DECLINED || undefined,
  };
}
