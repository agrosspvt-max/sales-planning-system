import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { isTestingApp, siteUrl } from "@/features/testing/environment";
import { LoginForm } from "./login-form";

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ refused?: string }> }) {
  if (!isTestingApp()) return <LoginForm />;
  // The Testing Workspace has no passwords. It opens only from the owner's production profile.
  const production = siteUrl(process.env.PRODUCTION_APP_URL);
  const { refused } = await searchParams;
  return (
    <div className="flex min-h-screen flex-col">
      <div className="bg-orange-500 px-4 py-2 text-center text-sm font-semibold text-black">TEST MODE</div>
      <div className="flex flex-1 items-center justify-center bg-muted/30 px-4">
        <Card className="w-full max-w-sm">
          <CardHeader>
            <CardTitle className="text-xl">Testing Workspace</CardTitle>
            <CardDescription>
              {refused
                ? "That link was already used or is too old, or the testing database is not ready. Open the workspace again from production."
                : "Open the workspace from your profile menu in the production site."}
            </CardDescription>
          </CardHeader>
          {production && <CardContent><Button asChild className="w-full"><a href={`${production}/testing-workspace`}>Open from production</a></Button></CardContent>}
        </Card>
      </div>
    </div>
  );
}
