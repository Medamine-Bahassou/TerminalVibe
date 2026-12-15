Plain text first, then **markdown**, <b>bold</b>, <i>italic</i>, <u>underline</u>, <ins>inserted</ins>, <s>struck</s>, <del>deleted</del>, <mark>marked</mark>, <small>small</small>, <big>big</big>, H<sub>2</sub>O, x<sup>2</sup>, <kbd>Ctrl</kbd>+<kbd>K</kbd>, <code>code</code>, <samp>samp</samp>, <var>x</var>, <abbr title="HyperText Markup Language">HTML</abbr>, <dfn>term</dfn>, <q>quoted</q>, <cite>Cited</cite>, <time datetime="2026-01-01">1 Jan 2026</time>, <ruby>漢<rt>kan</rt></ruby> and <a href="https://example.com">a link</a>.

<details open>
<summary>Open details</summary>

Paragraph inside, with a list:

- item **a**
- item b

```js
const x = 1; // same block as <pre> below
```
</details>

<details><summary><h3>Closed, with a heading</h3></summary>hidden</details>

Text after the details.

<h1>Heading 1</h1>
<h2 style="color:#4f46e5;border-bottom:2px solid #4f46e5">Heading 2</h2>
<h3>Heading 3</h3>
<p>A paragraph with <font color="red">red</font>, <span style="color:green">green</span>, <span style="color:orange">orange</span>, <span style="color:#3b82f6">blue</span>, <span style="color:#888">gray</span> and <span style="background:yellow">highlighted</span> text.</p>

<table border="1">
  <caption>Table caption</caption>
  <thead><tr style="background:#f2f2f2"><th>Name</th><th>State</th><th align="right">Value</th></tr></thead>
  <tbody>
    <tr><td>One</td><td><span style="background:#dcfce7;color:#166534;padding:2px 8px;border-radius:12px">Passed</span></td><td align="right">1</td></tr>
    <tr><td>Two</td><td><span style="background:#fee2e2;color:#991b1b;padding:2px 8px;border-radius:12px">Failed</span></td><td align="right">2</td></tr>
    <tr><td>Three</td><td><span style="background:#e5e7eb;color:#374151;padding:2px 8px;border-radius:12px">Skipped</span></td><td align="right">3</td></tr>
  </tbody>
  <tfoot><tr><td>Total</td><td></td><td align="right">6</td></tr></tfoot>
</table>

<div style="max-width:720px;padding:24px;border:1px solid #333;border-radius:12px;background:#161616">
<h2>Sales dashboard (sample data)</h2>
<div style="display:grid;grid-template-columns:repeat(3,1fr);gap:16px"><div style="padding:16px;border:1px solid #333"><div style="color:#999">Total revenue</div><div style="font-size:24px;font-weight:700">$260k</div></div><div style="padding:16px;border:1px solid #333"><div style="color:#999">Best month</div><div style="font-size:24px;font-weight:700">Jun</div></div><div style="padding:16px;border:1px solid #333"><div style="color:#999">Growth</div><div style="font-size:24px;font-weight:700">+88%</div></div></div>
<p style="color:#999">Monthly revenue ($k)</p>
<div style="display:flex;gap:20px;align-items:flex-end"><div style="flex:1;text-align:center"><div>32</div><div style="height:64px;background:#60a5fa;border-radius:4px"></div><div style="color:#888">Jan</div></div><div style="flex:1;text-align:center"><div>38</div><div style="height:76px;background:#60a5fa;border-radius:4px"></div><div style="color:#888">Feb</div></div><div style="flex:1;text-align:center"><div>35</div><div style="height:70px;background:#60a5fa;border-radius:4px"></div><div style="color:#888">Mar</div></div><div style="flex:1;text-align:center"><div>44</div><div style="height:88px;background:#60a5fa;border-radius:4px"></div><div style="color:#888">Apr</div></div><div style="flex:1;text-align:center"><div>51</div><div style="height:102px;background:#60a5fa;border-radius:4px"></div><div style="color:#888">May</div></div><div style="flex:1;text-align:center"><div>60</div><div style="height:120px;background:#60a5fa;border-radius:4px"></div><div style="color:#888">Jun</div></div></div>
</div>

<div style="display:flex;gap:12px">
  <div style="flex:1;padding:16px;border-radius:12px;background:linear-gradient(135deg,#667eea,#764ba2);color:#fff;box-shadow:0 10px 30px rgba(0,0,0,.4)"><div style="font-size:12px;text-transform:uppercase;letter-spacing:1px;opacity:.8">Revenue</div><div style="font-size:32px;font-weight:800">$12,400</div></div>
  <div style="flex:1;padding:16px;border:1px solid #ddd;border-radius:12px;background:#fff;color:#111"><h3 style="margin:0">Card</h3><p style="color:#666">Muted description</p></div>
  <div style="flex:1;padding:16px;border:2px solid #555;border-radius:8px">Outlined <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M5 12l5 5L20 7"/></svg></div>
</div>

<div style="background:#eff6ff;border-left:4px solid #3b82f6;padding:12px"><strong style="color:#1d4ed8">Info</strong><br>A note with a colored strip.</div>
<div style="background:#fffbeb;border:1px solid #f59e0b;padding:12px;margin-top:8px"><strong style="color:#b45309">Warning</strong><br>Something to check.</div>
<div style="background:#fef2f2;padding:12px;margin-top:8px"><strong style="color:#b91c1c">Error</strong><br>Something broke.</div>

<p>Progress</p>
<div style="background:#e5e7eb;border-radius:9999px;height:8px"><div style="width:65%;height:8px;background:#22c55e;border-radius:9999px"></div></div>

<ul><li>Bullet<ul><li>Nested</li></ul></li><li><p>Paragraph item</p></li></ul>
<ol><li>First</li><li>Second</li></ol>
<dl><dt>Term</dt><dd>Definition</dd><dt>Other term</dt><dd>Other definition</dd></dl>
<blockquote><p>A quote.</p><footer>Someone, <cite>Somewhere</cite></footer></blockquote>
<hr>
<figure><svg width="120" height="40" viewBox="0 0 120 40"><rect width="120" height="40" rx="8" fill="#8b9dff"/></svg><figcaption>Figure caption</figcaption></figure>
<p align="center"><a href="https://example.com" style="display:inline-block;background:#4f46e5;color:#fff;padding:10px 20px;border-radius:6px;text-decoration:none">Button link</a></p>
<pre><code class="language-tsx">import Markdown from "react-markdown";
&lt;Markdown rehypePlugins={[rehypeRaw]}&gt;{response}&lt;/Markdown&gt;</code></pre>
<address>An address</address>

Last line of text.
