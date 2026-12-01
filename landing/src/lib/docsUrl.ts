import { deskUrl } from '../hooks/useDeskSession';

/**
 * The developer docs, served by the product at /docs on the desk's own host
 * (http://localhost:4301/docs in development, /docs beside the home page when deployed).
 */
export const docsUrl = new URL('/docs', new URL(deskUrl, typeof window === 'undefined' ? 'http://localhost/' : window.location.href)).href;
