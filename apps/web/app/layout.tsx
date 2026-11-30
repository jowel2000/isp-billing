import type { Metadata } from 'next';
import { ErrorLogger } from '@/components/error-logger';
import { AutoTranslate } from '@/lib/auto-translate';
import { LanguageProvider } from '@/lib/i18n';
import { ThemeProvider } from '@/lib/theme';
import './globals.css';

export const metadata: Metadata = {
  title: 'JR COMMUNICATION — ISP Billing',
  description: 'Smart ISP billing, client portal and upstream sync',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="bn" data-theme="light">
      <body>
        <ThemeProvider>
          <LanguageProvider>
            <AutoTranslate />
            <ErrorLogger />
            {children}
          </LanguageProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}
