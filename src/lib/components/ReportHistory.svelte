<script lang="ts">
  import history from "virtual:report-history";
  export let reportPath: string;

  const repository = "https://github.com/ranked-vote/approval.vote";

  $: report = history[reportPath];
</script>

{#if report}
  <p class="report-history">
    Added <a href={`${repository}/commit/${report.added.commit}`}><time datetime={report.added.date}>{report.added.date}</time></a>
    · Last updated <a href={`${repository}/commit/${report.updated.commit}`}><time datetime={report.updated.date}>{report.updated.date}</time></a>
  </p>
{/if}

<style>
  .report-history {
    color: #737373;
    font-size: 0.875rem;
  }

  .report-history a {
    color: inherit;
    text-decoration: underline;
  }

  @media (prefers-color-scheme: dark) {
    .report-history {
      color: #a6a6a6;
    }
  }
</style>
