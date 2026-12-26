import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  typedRoutes: false,
  // The user's home directory also contains a package-lock.json. Declare this repository explicitly so Next
  // does not infer /Users/rahmani as the workspace root or trace unrelated files above the project.
  outputFileTracingRoot: process.cwd(),
  // Only the testing project's build tells its pages which site they are on; a production build has no such value.
  ...(process.env.APP_ENV === "testing" ? { env: { NEXT_PUBLIC_TESTING_SITE: "1" } } : {}),
};

export default nextConfig;
