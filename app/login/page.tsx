import { EMAIL_PROVIDER_ID, GOOGLE_SIGN_IN, signIn } from "@/lib/auth";
import { getI18n } from "@/lib/i18n/server";
import { getCampaignTemplate } from "@/lib/templates/campaign-templates";
import { DemoNotice } from "@/components/demo-notice";
import { isPublicDemoHost } from "@/lib/env";
import { LogoMark } from "@/components/site/logo";
import { siteClass } from "@/components/site/shell";
import Link from "next/link";
import { ArrowUpRightIcon, CaretLeftIcon } from "@/components/site/icons";
import "../site.css";

const GITHUB_URL = "https://github.com/diwenne/openreply";
const SETUP_DOCS_URL = `${GITHUB_URL}/blob/main/docs/setup.md`;

export async function generateMetadata() {
  const { t } = await getI18n();
  return {
    title: t("Login - Amitec Reply"),
    description: t("Sign in to manage Instagram comment-to-DM campaigns."),
  };
}

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{
    checkEmail?: string;
    callbackUrl?: string;
    template?: string;
  }>;
}) {
  const { t } = await getI18n();
  if (await isPublicDemoHost()) {
    return (
      <div className={`${siteClass} auth`}>
        <Link href="/" className="auth-back body-5">
          <CaretLeftIcon /> {t("Back to home")}
        </Link>
        <div className="auth-card">
          <div>
            <div className="auth-head">
              <h1 className="heading-5">{t("Sign-in is off on this demo")}</h1>
              <p className="body-6">
                {t("This is the public demo — it doesn’t create real accounts or send DMs. To use Amitec Reply for real, clone it and run your own instance with your own Meta app and domain.")}
              </p>
            </div>
            <a
              href={SETUP_DOCS_URL}
              target="_blank"
              rel="noreferrer"
              className="btn btn-primary button-md"
            >
              {t("Clone it yourself")} <ArrowUpRightIcon />
            </a>
          </div>
        </div>
      </div>
    );
  }

  const params = await searchParams;
  const checkEmail = params.checkEmail === "1";
  const selectedTemplate = getCampaignTemplate(params.template);
  const templateCallbackUrl = selectedTemplate
    ? `/campaigns/new?template=${selectedTemplate.slug}`
    : null;
  const callbackUrl = params.callbackUrl ?? templateCallbackUrl ?? "/dashboard";

  async function signInWithGoogle() {
    "use server";
    await signIn("google", { redirectTo: callbackUrl });
  }

  async function sendMagicLink(formData: FormData) {
    "use server";
    await signIn(EMAIL_PROVIDER_ID, {
      email: String(formData.get("email") ?? ""),
      redirectTo: callbackUrl,
    });
  }

  return (
    <div className={`${siteClass} auth`}>
      <Link href="/" className="auth-back body-5">
        <CaretLeftIcon /> {t("Back to home")}
      </Link>
      <div style={{ width: "100%", maxWidth: 416 }}>
        <DemoNotice variant="panel" />
        <div className="auth-card">
          <div>
            <div className="auth-head">
              <h1 className={checkEmail ? "heading-5" : "wordmark"} style={checkEmail ? undefined : { fontSize: 32, lineHeight: "40px" }}>
                {checkEmail ? (
                  t("Check your email")
                ) : (
                  <>
                    <LogoMark className="wordmark-mark" />
                    <span>Amitec Reply</span>
                  </>
                )}
              </h1>
              <p className="body-6">
                {checkEmail
                  ? t("We sent you a secure sign-in link. Open it on this device to continue.")
                  : selectedTemplate
                    ? t("Sign in to use the {name} template.", { name: selectedTemplate.title })
                    : t("Sign in by email, then connect your Instagram professional account.")}
              </p>
            </div>

            {selectedTemplate && !checkEmail && (
              <div className="notice body-6">
                <span className="caption-4 muted">{t("Template selected")}</span>
                <p className="body-4">{selectedTemplate.title}</p>
              </div>
            )}

            {!checkEmail && GOOGLE_SIGN_IN && (
              <form action={signInWithGoogle} style={{ marginBottom: 24 }}>
                <button type="submit" className="btn button-md">
                  <GoogleIcon /> {t("Continue with Google")}
                </button>
              </form>
            )}

            {!checkEmail && (
              <form action={sendMagicLink}>
                <div className="field">
                  <label htmlFor="email">{t("Work email")}</label>
                  <input
                    id="email"
                    name="email"
                    type="email"
                    required
                    autoComplete="email"
                    placeholder="you@company.com"
                    className="input"
                  />
                </div>
                <button type="submit" className="btn btn-primary button-md">
                  {t("Email me a magic link")}
                </button>
              </form>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

/** Google's "G", as its sign-in button guidelines ask. */
function GoogleIcon() {
  return (
    <svg viewBox="0 0 48 48" aria-hidden="true">
      <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
      <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
      <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
      <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
    </svg>
  );
}
