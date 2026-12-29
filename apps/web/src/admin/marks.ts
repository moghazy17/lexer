export function adminMarks(story: {
  isPublished: boolean;
  isPinned: boolean;
  isHidden: boolean;
  lifecycle: 'active' | 'closed';
  hasHeadline: boolean;
  isMerged?: boolean;
}): string[] {
  const marks: string[] = [];
  if (story.isPublished) marks.push('Published');
  if (story.isPinned) marks.push('Pinned');
  if (story.isHidden) marks.push('Hidden');
  if (story.lifecycle === 'closed') marks.push('Closed');
  if (story.isMerged) marks.push('Merged');
  if (!story.hasHeadline) marks.push('No Headline');
  return marks;
}
