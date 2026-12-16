export default async () => {
  await Promise.all((globalThis.__ERP_CONTAINERS__ ?? []).map((c) => c.stop()));
};
