/**
 * Between a reply's parts: steps in a row sit together (4px) and prose stands 8px
 * off them, the same as between its own paragraphs. Prose is marked `data-prose`;
 * the action row keeps hugging it. Phone: 12px everywhere, for the 17px reading size.
 */
export const PART_SPACING =
  'space-y-1 phone:space-y-3 [&>[data-prose]:not(:first-child,:empty)]:mt-2 phone:[&>[data-prose]:not(:first-child,:empty)]:mt-3 [&>[data-prose]:not(:empty)+:not([data-slot=message-footer])]:mt-2 phone:[&>[data-prose]:not(:empty)+:not([data-slot=message-footer])]:mt-3'
