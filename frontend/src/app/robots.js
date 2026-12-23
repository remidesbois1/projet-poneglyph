import { SITE_URL } from "@/lib/site";

export default function robots() {
    return {
        rules: {
            userAgent: '*',
            allow: '/',
            // Workspace routes live under each series. /sandbox itself stays open, not its technical test pages.
            disallow: ['/api/', '/*/admin', '/*/moderation', '/*/my-submissions', '/*?q=', '/*&q=', '/sandbox/'],
        },
        sitemap: `${SITE_URL}/sitemap.xml`,
    };
}
