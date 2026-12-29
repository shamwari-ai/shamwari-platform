/**
 * Refuses a form posted from another site. A post that changes something here
 * must name this site as its origin; there is no other way to write.
 */
export const isCrossSitePost = (request: Request, url: URL): boolean =>
  !["GET", "HEAD", "OPTIONS"].includes(request.method) &&
  request.headers.get("origin") !== url.origin;
