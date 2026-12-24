import { describe, it, expect, vi } from "vitest";
import { plainText } from "./plain-text";

describe("plainText", () => {
  it.each([
    // Real DigitalNZ records (Manawatū Heritage 48665691, 43172865, Antarctica NZ 38702418,
    // Hawke's Bay Knowledge Bank 44011413).
    [
      "<p>Image showing the two piece Swampwitch performing at Snails Artist Run Space. &nbsp;&nbsp;Swampwitch are Sarah Bingle and Jen Stein. &nbsp;</p>",
      "Image showing the two piece Swampwitch performing at Snails Artist Run Space. Swampwitch are Sarah Bingle and Jen Stein.",
    ],
    ["Slip in the Manawatū Gorge&nbsp;", "Slip in the Manawatū Gorge"],
    [
      "Our camp on the Ross Ice Shelf,nbsp; ca 10 kms west of Scottnbsp;was visited.nbsp; So",
      "Our camp on the Ross Ice Shelf, ca 10 kms west of Scott was visited. So",
    ],
    [
      "Primary Schools’ Relay 1932 PARKVALE 1933&nbsp;&nbsp;&nbsp;&nbsp; ”&nbsp;&nbsp;&nbsp; “",
      "Primary Schools’ Relay 1932 PARKVALE 1933 ” “",
    ],
    ["First line<br>second<BR/>third", "First line second third"],
    ["<p>One</p><p>Two</p>", "One Two"],
    ["Tom &amp; Jerry &quot;quoted&quot; &#8211; &#x2014; &rsquo; &amacr;", "Tom & Jerry \"quoted\" – — ’ ā"],
    ["<!-- note -->Kept", "Kept"],
    ["a < b and c > d", "a < b and c > d"],
    ["3<5", "3<5"],
    ["Plain text", "Plain text"],
    ["A<p<em>>B", "A B"],
    ["n&nbspnbsp;;", "n&nbsp ;"],
    ["Slip in the Gorge&amp;nbsp;", "Slip in the Gorge"],
    ["Ma<b>ā</b>ori <SPAN class='x'>text</SPAN>", "Maāori text"],
    ["<dt>Photographer</dt><dd>Unknown</dd>", "Photographer Unknown"],
    ["Line one<pre>Line two</pre>", "Line one Line two"],
    ["Word<o:p></o:p>paste", "Word paste"],
    ["Jane Smith <jane@example.org>", "Jane Smith <jane@example.org>"],
    ["<Untitled photograph>", "<Untitled photograph>"],
    ["x <y and z> w", "x <y and z> w"],
    ["Notes&copyright held", "Notes&copyright held"],
    ["Smith&notes & more", "Smith&notes & more"],
    ["Smith&notes; more &copyright; 2001 &madeup;", "Smith&notes; more &copyright; 2001 &madeup;"],
    ["&#x101; &#257; &semi;", "ā ā ;"],
    ["Before<script>alert(1)", "Before alert(1)"],
    ["Text</script> more</style>", "Text more"],
    ["<iframe src=x></iframe>Video<video></video>", "Video"],
    ["<!DOCTYPE html><![CDATA[x]]>Doc", "x Doc"],
    ["<style>p{color:red}</style>Portrait", "Portrait"],
    ["Caption <!-- internal note", "Caption internal note"],
    ["Notes on the <style> of the period: carved kauri", "Notes on the of the period: carved kauri"],
    ["Smith <a collection donated 1950>", "Smith <a collection donated 1950>"],
    ["x <b and c> y", "x <b and c> y"],
    ["<a href='https://example.org'>Link</a> and <br > end", "Link and end"],
    ["Tom&amp;rsquo;s wharf &amp;lt;p&amp;gt;", "Tom’s wharf"],
    ["&amp;amp;amp; &amp;#160;x", "& x"],
    ["&lt;p&gt;View of the wharf&lt;/p&gt;", "View of the wharf"],
    ["a &lt; b", "a < b"],
    ["  spaced \n\t out  ", "spaced out"],
  ])("cleans %j", (input, expected) => {
    expect(plainText(input)).toBe(expected);
  });

  it("returns an empty string for markup with no text", () => {
    expect(plainText("<p>&nbsp;</p>")).toBe("");
  });

  it("drops script markup, raw or escaped, and never hands markup to the HTML parser", () => {
    const parse = vi.spyOn(DOMParser.prototype, "parseFromString");
    expect(plainText("<script>alert(1)</script>Caption")).toBe("Caption");
    expect(plainText("&lt;script&gt;alert(1)&lt;/script&gt;Caption &rsquo;")).toBe("Caption ’");
    expect(plainText("<img src=x onerror=alert(1)>Caption")).toBe("Caption");
    expect(plainText("&lt;img src=x onerror=alert(1)&gt;Caption &eacute;")).toBe("Caption é");
    expect(parse).toHaveBeenCalled();
    for (const [input] of parse.mock.calls) expect(input).toMatch(/^&[#a-z0-9]+;$/i);
    parse.mockRestore();
  });

  it("cleans long, oddly shaped text quickly", () => {
    const inputs = [
      "&" + "amp;".repeat(50000),
      "<script>".repeat(20000) + "</style>",
      "<p<em>".repeat(20000) + ">".repeat(20000),
      "<a" + " =".repeat(50000),
      "&lt;p&gt;".repeat(20000),
    ];
    for (const input of inputs) {
      const start = performance.now();
      plainText(input);
      expect(performance.now() - start).toBeLessThan(1000);
    }
  });
});
