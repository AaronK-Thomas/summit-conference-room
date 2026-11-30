/**
 * The sitemap, built from the same page list the tests use. Sitemaps need absolute URLs, so until
 * `site` is set in astro.config.mjs it lists nothing (the site is noindex until launch anyway).
 */
import type { APIRoute } from 'astro';
import { sitePages } from '../content/site';

export const GET: APIRoute = ({ site }) => {
  const urls = site ? sitePages.map((path) => `  <url><loc>${new URL(path, site).href}</loc></url>`) : [];
  const body = ['<?xml version="1.0" encoding="UTF-8"?>', '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">', ...urls, '</urlset>', ''];
  return new Response(body.join('\n'), { headers: { 'Content-Type': 'application/xml; charset=utf-8' } });
};
