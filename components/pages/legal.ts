/**
 * Placeholder legal text, pending review by counsel. Taken from the CUSP Framer
 * project's "Privacy Policy" and "Terms of Service" collections, which keep the
 * template's generic wording with CUSP's name. None of it is CUSP's final policy
 * or terms, and none of it is legal advice.
 *
 * Deviation from Framer: the template's terms describe "brand design services",
 * design payments and design ownership, which would be false claims about CUSP.
 * Those three sections are replaced with bracketed placeholders for counsel.
 */
export type LegalBlock = { p: string } | { h: string } | { ul: string[] };

export type LegalDoc = {
  eyebrow: string;
  title: string;
  subtitle: string;
  blocks: LegalBlock[];
};

const subtitle = "Placeholder, pending counsel review";

export const privacyPolicy: LegalDoc = {
  eyebrow: "Legal",
  title: "Privacy Policy",
  subtitle,
  blocks: [
    { p: "Placeholder text pending review by counsel. This is not CUSP’s final privacy policy, and nothing on this site is legal advice." },
    { h: "1. Introduction" },
    { p: "Welcome to CUSP (\"we,\" \"our,\" \"us\"). Your privacy is important to us. This Privacy Policy outlines how we collect, use, disclose, and protect your information when you visit our website [CUSP website address] (the \"Website\"). By using the Website, you agree to the terms outlined in this Privacy Policy." },
    { h: "2. Information We Collect" },
    { p: "We collect both personal and non-personal information to improve our services and provide you with a seamless experience. This may include:" },
    {
      ul: [
        "Personal Information: Name, email address, phone number, billing information, and any other details you provide when contacting us or using our services.",
        "Non-Personal Information: Browser type, device information, IP address, pages visited, and other analytics data collected automatically.",
        "Wallet app: which wallet app you sign in with. We publish only how many wallets use each one.",
      ],
    },
    { h: "3. How We Use Your Information" },
    { p: "We use the collected information to:" },
    {
      ul: [
        "Provide and improve our services.",
        "Communicate with you regarding inquiries, projects, or support requests.",
        "Process payments and transactions.",
        "Personalize your experience on our Website.",
        "Improve Website functionality and security.",
        "Comply with legal obligations.",
      ],
    },
    { h: "4. Sharing and Disclosure" },
    { p: "We do not sell or rent your personal information. However, we may share your information with:" },
    {
      ul: [
        "Service providers assisting us in operating our Website and business (e.g., payment processors, hosting providers).",
        "Legal authorities if required to comply with legal obligations or protect our rights.",
        "Third parties in case of a business transfer, such as a merger or acquisition.",
      ],
    },
    { h: "5. Cookies and Tracking Technologies" },
    { p: "We use cookies and similar tracking technologies to analyze website traffic and enhance user experience. You can control cookie preferences through your browser settings." },
    { h: "6. Data Security" },
    { p: "We implement industry-standard security measures to protect your personal information. However, no method of transmission over the internet is 100% secure, and we cannot guarantee absolute security." },
    { h: "7. Termination" },
    { p: "We reserve the right to terminate or suspend access to our Website or services at any time if a user violates these Terms of Service." },
    { h: "8. Your Rights" },
    { p: "Depending on your jurisdiction, you may have the right to:" },
    {
      ul: [
        "Access, correct, or delete your personal information.",
        "Opt out of marketing communications.",
        "Restrict or object to data processing.",
        "Request data portability. To exercise these rights, contact us at [your email address].",
      ],
    },
    { h: "9. Third-Party Links" },
    { p: "Our Website may contain links to third-party sites. We are not responsible for their privacy practices and encourage you to review their policies." },
  ],
};

export const termsOfService: LegalDoc = {
  eyebrow: "Legal",
  title: "Terms of Service",
  subtitle,
  blocks: [
    { p: "Placeholder text pending review by counsel. These are not CUSP’s final terms, and nothing on this site is legal advice." },
    { h: "1. Introduction" },
    { p: "Welcome to CUSP (\"we,\" \"our,\" \"us\"). By accessing and using our website [CUSP website address] (the \"Website\") and services, you agree to comply with and be bound by these Terms of Service. If you do not agree to these terms, please do not use our Website." },
    { h: "2. Services" },
    { p: "[Description of CUSP’s services, to be written by counsel.]" },
    { h: "3. User Responsibilities" },
    { p: "By using our Website, you agree that you will not:" },
    {
      ul: [
        "Use our services for any unlawful purpose.",
        "Infringe on any intellectual property rights.",
        "Attempt to hack, disrupt, or modify our Website.",
        "Use our content without permission.",
      ],
    },
    { p: "If you run a node, you choose which models it serves. You may not use it to serve or produce content that is illegal." },
    { h: "4. Payments and Refunds" },
    { p: "[Payment, refund and settlement terms, to be written by counsel.]" },
    { h: "5. Intellectual Property" },
    { p: "[Intellectual property terms, to be written by counsel.]" },
    { h: "6. Limitation of Liability" },
    { p: "We are not liable for any damages, including lost profits or data, resulting from the use of our Website or services. We do not guarantee that our Website will be error-free or uninterrupted." },
    { h: "7. Termination" },
    { p: "We reserve the right to terminate or suspend access to our Website or services at any time if a user violates these Terms of Service." },
    { h: "8. Changes to These Terms" },
    { p: "We may update these Terms from time to time. Continued use of the Website after changes are posted constitutes acceptance of the revised Terms." },
    { h: "9. Governing Law" },
    { p: "These Terms are governed by the laws of [Your Jurisdiction]. Any disputes shall be resolved in the courts of [Your Jurisdiction]." },
  ],
};
