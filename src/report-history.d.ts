declare module "virtual:report-history" {
  type Revision = { commit: string; date: string };
  const history: Record<string, { added: Revision; updated: Revision } | undefined>;
  export default history;
}
