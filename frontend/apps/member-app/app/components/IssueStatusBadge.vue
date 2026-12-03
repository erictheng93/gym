<script setup lang="ts">
/**
 * Issue Status Badge Component
 * Submitted = orange, in progress = blue, resolved = green, closed = gray
 */
import type { IssueStatus } from '../schemas/issue.schema'

const props = defineProps<{
  status: IssueStatus
  large?: boolean
}>()

const { getStatusLabel } = useIssues()

const BADGE_CLASS: Record<IssueStatus, string> = {
  SUBMITTED: 'badge-warning',
  IN_PROGRESS: 'badge-accent',
  RESOLVED: 'badge-success',
  CLOSED: '',
}
</script>

<template>
  <span class="badge badge--dot" :class="[BADGE_CLASS[props.status], { 'badge--lg': large }]">
    {{ getStatusLabel(props.status) }}
  </span>
</template>
