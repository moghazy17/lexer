import type { MiddlewareHandler } from 'astro';

export const onRequest: MiddlewareHandler = async ({ url }, next) => {
  try {
    return await next();
  } catch (error) {
    console.error(error);
  }

  try {
    const page = await next(new Request(new URL('/500', url)));
    return new Response(page.body, { status: 503, headers: page.headers });
  } catch (error) {
    console.error(error);
    return new Response('Please try again soon.', { status: 503 });
  }
};
