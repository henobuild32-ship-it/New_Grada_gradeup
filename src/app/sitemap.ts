import {appUrl as getGradeUpUrl} from '@/lib/app-url';
import type { MetadataRoute } from 'next';

export default function sitemap(): MetadataRoute.Sitemap {
  const baseUrl = getGradeUpUrl();
  return [
    '',
    '/faq',
    '/confidentialite',
    '/merci',
  ].map((path) => ({
    url: `${baseUrl}${path}`,
    lastModified: new Date(),
    changeFrequency: path === '' ? 'weekly' : 'monthly',
    priority: path === '' ? 1 : 0.5,
  }));
}
