# Tab Cleanup

When your turn ends, every tab you opened is closed. Tabs the user opened stay open and are released.

- To keep a tab open for the user, call `tab.markDeliverable()`. Use it when the page itself is the result: a document or form you created, a dashboard, a local app you were asked to open or leave running, or any page the user asked to see or keep.
- To keep working on a page in a later turn, call `tab.markHandoff()`. Use it when the work has to continue from that live page, such as one waiting for a login, a payment, a CAPTCHA or the user's answer. The tab stays under your control.
- A mark lasts for this turn. The last one made on a tab counts. Mark a handed-off tab again in each later turn that uses the browser, for as long as it is needed.
- Leave everything else unmarked: searches, sources, intermediate steps, duplicates, blank pages and errors. If the answer can be given in your reply, the page does not need to stay.
