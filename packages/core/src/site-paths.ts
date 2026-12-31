/** A value as one part of a path. Colons are allowed there, so a DID stays readable; everything else is encoded. */
export const pathPart = (value: string) => encodeURIComponent(value).replaceAll('%3A', ':');

/** A jam's address on the site, and the link people send. */
export const jamRoomPath = (host: string, key: string) => `/jam/${pathPart(`${host}~${key}`)}`;
