<script lang="ts">
  export let reportPath: string;

  type Revision = { commit: string; date: string };
  type History = Record<string, { added: Revision; updated: Revision }>;

  const modules = import.meta.glob<History>("../report-history.generated.json", {
    eager: true,
    import: "default",
  });
  const history = modules["../report-history.generated.json"];
  const repository = "https://github.com/ranked-vote/approval.vote";

  $: report = history?.[reportPath];
</script>

{#if report}
  <p class="report-history">
    Added <a href={`${repository}/commit/${report.added.commit}`}><time datetime={report.added.date}>{report.added.date}</time></a>
    · Last updated <a href={`${repository}/commit/${report.updated.commit}`}><time datetime={report.updated.date}>{report.updated.date}</time></a>
  </p>
{/if}

<style>
  .report-history {
    font-size: 0.875rem;
  }
</style>
