import type { Metadata } from "next";
import { Inter, Instrument_Serif, Manrope } from "next/font/google";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Toaster } from "@/components/ui/sonner";
import { I18nProvider } from "@/components/i18n";
import { LOCALES } from "@/lib/i18n/locale";
import { getT } from "@/server/i18n";
import "../globals.css";

const inter = Inter({
  variable: "--font-inter",
  subsets: ["latin"],
});

const manrope = Manrope({
  variable: "--font-manrope",
  subsets: ["latin"],
  weight: ["600", "700", "800"],
});

const instrument = Instrument_Serif({
  variable: "--font-instrument",
  subsets: ["latin"],
  weight: "400",
  style: "italic",
});

// One static version of every page per language: the proxy picks which one to serve.
export function generateStaticParams() {
  return LOCALES.map((lang) => ({ lang }));
}

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getT();
  return {
    title: { template: "%s · Plugchat", default: "Plugchat" },
    description: t.common.appDescription,
  };
}

export default async function RootLayout({ children }: LayoutProps<"/[lang]">) {
  const { locale, t } = await getT();
  return (
    <html lang={locale} className={`${inter.variable} ${manrope.variable} ${instrument.variable} h-full`}>
      <body className="min-h-full">
        <I18nProvider locale={locale} messages={t}>
          <TooltipProvider delay={300}>{children}</TooltipProvider>
        </I18nProvider>
        <Toaster position="bottom-right" theme="light" duration={4000} />
      </body>
    </html>
  );
}
