import assert from 'node:assert/strict';
import test from 'node:test';

import {
  detectLanguage,
  highlightLine,
  highlightLines,
  languageDisplayName,
} from '../src/highlight.js';
import { renderPatchHtml } from '../src/ui/diffRenderer.js';

test('detectLanguage and languageDisplayName recognize Alchitry HDL and constraint extensions', () => {
  assert.equal(detectLanguage('source/alchitry_top.luc'), 'lucid');
  assert.equal(languageDisplayName('lucid'), 'Lucid');
  assert.equal(detectLanguage('rtl/uart_rx.sv'), 'systemverilog');
  assert.equal(detectLanguage('rtl/defs.svh'), 'systemverilog');
  assert.equal(detectLanguage('rtl/legacy.v'), 'verilog');
  assert.equal(detectLanguage('rtl/legacy.vh'), 'verilog');
  assert.equal(detectLanguage('constraint/alchitry.acf'), 'acf');
  assert.equal(detectLanguage('constraint/au.xdc'), 'xdc');
  assert.equal(detectLanguage('scripts/build.tcl'), 'xdc');
  assert.equal(detectLanguage('constraint/cu.sdc'), 'sdc');
  assert.equal(detectLanguage('constraint/cu.pcf'), 'pcf');
  assert.equal(detectLanguage('project.alp'), 'json');
  assert.equal(detectLanguage('README.md'), 'markdown');
  assert.equal(detectLanguage('shaders/wave.wgsl'), 'shader');
  assert.equal(detectLanguage('index.html'), 'markup');
  assert.equal(detectLanguage('styles/app.css'), 'css');
});

test('Lucid highlights modules, declarations, radix literals, $functions, dup/concat, constants, and disambiguates identifiers', () => {
  const header = highlightLine('module alchitry_top (input clk, output led[8]) {', 'lucid');
  assert.match(header, /<span class="tok-module">module<\/span>/);
  assert.match(header, /<span class="tok-decl">input<\/span>/);
  assert.match(header, /<span class="tok-decl">output<\/span>/);

  const expr = highlightLine('sig data = c{4x{b0}, 8hFF, 8sd-1, sh1A, $clog2(CLK_FREQ)};', 'lucid');
  assert.match(expr, /<span class="tok-decl">sig<\/span> data = /);
  assert.match(expr, /<span class="tok-op">c\{<\/span>/);
  assert.match(expr, /<span class="tok-number">4<\/span><span class="tok-op">x\{<\/span>/);
  assert.match(expr, /<span class="tok-number">b0<\/span>/);
  assert.match(expr, /<span class="tok-number">8hFF<\/span>/);
  assert.match(expr, /<span class="tok-number">8sd-1<\/span>/);
  assert.match(expr, /<span class="tok-number">sh1A<\/span>/);
  assert.match(expr, /<span class="tok-fn">\$clog2<\/span>/);
  assert.match(expr, /<span class="tok-const">CLK_FREQ<\/span>/);

  const hls = highlightLine('#[pipeline] hls module fir (fixed<16, 8> stream input x) {', 'lucid');
  assert.match(hls, /<span class="tok-meta">#\[pipeline\]<\/span>/);
  assert.match(hls, /<span class="tok-module">hls<\/span>/);
  assert.match(hls, /<span class="tok-type">fixed<\/span>/);
  assert.match(hls, /<span class="tok-decl">stream<\/span>/);

  // Identifiers starting with h/b/d/s and bare uppercase constants like B0/D0/H0 must not be numbers
  const idents = highlightLine('hex_val = btn_in + d_out + state + B0 + D0 + H0;', 'lucid');
  assert.equal(idents.includes('tok-number'), false);
  assert.match(idents, /<span class="tok-const">B0<\/span>/);
  assert.match(idents, /<span class="tok-const">D0<\/span>/);
  assert.match(idents, /<span class="tok-const">H0<\/span>/);
});

test('SystemVerilog and Verilog highlight directives, radix/fill/time literals, attributes, ports, and namespaces', () => {
  const dir = highlightLine('`define CLK_NS 10ns // clock period', 'systemverilog');
  assert.match(dir, /<span class="tok-meta">`define<\/span>/);
  assert.match(dir, /<span class="tok-const">CLK_NS<\/span>/);
  assert.match(dir, /<span class="tok-number">10ns<\/span>/);
  assert.match(dir, /<span class="tok-comment">\/\/ clock period<\/span>/);

  const sv = highlightLine("always_ff @(posedge clk) if (rst) cnt <= '0; else cnt <= 8'hA5 + pkg::OFFSET;", 'systemverilog');
  assert.match(sv, /<span class="tok-kw">always_ff<\/span>/);
  assert.match(sv, /<span class="tok-kw">posedge<\/span>/);
  assert.match(sv, /<span class="tok-number">'0<\/span>/);
  assert.match(sv, /<span class="tok-number">8'hA5<\/span>/);
  assert.match(sv, /<span class="tok-type">pkg<\/span>::<span class="tok-const">OFFSET<\/span>/);

  const inst = highlightLine('(* keep = "true" *) uart_tx u0 (.clk(clk), .data($bits(bus)));', 'verilog');
  assert.match(inst, /<span class="tok-meta">\(\* keep = "true" \*\)<\/span>/);
  assert.match(inst, /\.<span class="tok-key">clk<\/span>\(/);
  assert.match(inst, /<span class="tok-fn">\$bits<\/span>/);
});

test('ACF highlights pins, frequencies, attributes, constants, and multi-line native blocks', () => {
  const pinLine = highlightLine('pin clk C12 FREQUENCY(100MHz), PULL(DOWN), STANDARD(LVCMOS33);', 'acf');
  assert.match(pinLine, /<span class="tok-decl">pin<\/span>/);
  assert.match(pinLine, /<span class="tok-kw">FREQUENCY<\/span>/);
  assert.match(pinLine, /<span class="tok-number">100MHz<\/span>/);
  assert.match(pinLine, /<span class="tok-kw">PULL<\/span>/);
  assert.match(pinLine, /<span class="tok-const">DOWN<\/span>/);
  assert.match(pinLine, /<span class="tok-kw">STANDARD<\/span>/);
  assert.match(pinLine, /<span class="tok-const">LVCMOS33<\/span>/);

  const nativeLines = highlightLines([
    'native {',
    '  set_property IOSTANDARD LVCMOS33 [get_ports acf_port(clk)]',
    '}',
    'pin led[0] K13;',
  ], 'acf');
  assert.match(nativeLines[0], /<span class="tok-module">native<\/span>/);
  assert.match(nativeLines[1], /<span class="tok-kw">set_property<\/span>/);
  assert.match(nativeLines[1], /<span class="tok-type">IOSTANDARD<\/span>/);
  assert.match(nativeLines[1], /<span class="tok-const">LVCMOS33<\/span>/);
  assert.match(nativeLines[1], /<span class="tok-fn">get_ports<\/span>/);
  assert.match(nativeLines[1], /<span class="tok-fn">acf_port<\/span>/);
  assert.match(nativeLines[3], /<span class="tok-decl">pin<\/span>/);
});

test('XDC, SDC, and PCF highlight commands, flags, queries, properties, variables, and constants', () => {
  const xdc = highlightLine('set_property -dict { PACKAGE_PIN N14 IOSTANDARD LVCMOS33 } [get_ports $clk_pin]', 'xdc');
  assert.match(xdc, /<span class="tok-kw">set_property<\/span>/);
  assert.match(xdc, /<span class="tok-decl">-dict<\/span>/);
  assert.match(xdc, /<span class="tok-type">PACKAGE_PIN<\/span>/);
  assert.match(xdc, /<span class="tok-type">IOSTANDARD<\/span>/);
  assert.match(xdc, /<span class="tok-const">LVCMOS33<\/span>/);
  assert.match(xdc, /<span class="tok-fn">get_ports<\/span>/);
  assert.match(xdc, /<span class="tok-meta">\$clk_pin<\/span>/);

  const sdc = highlightLine('create_clock -name clk -period 10.0 [get_ports clk]', 'sdc');
  assert.match(sdc, /<span class="tok-kw">create_clock<\/span>/);
  assert.match(sdc, /<span class="tok-decl">-period<\/span>/);
  assert.match(sdc, /<span class="tok-number">10\.0<\/span>/);
  assert.match(sdc, /<span class="tok-fn">get_ports<\/span>/);

  const pcf = highlightLine('set_io --warn-no-port -pullup yes led[0] P14 # green LED', 'pcf');
  assert.match(pcf, /<span class="tok-kw">set_io<\/span>/);
  assert.match(pcf, /<span class="tok-decl">--warn-no-port<\/span>/);
  assert.match(pcf, /<span class="tok-decl">-pullup<\/span>/);
  assert.match(pcf, /<span class="tok-const">yes<\/span>/);
  assert.match(pcf, /<span class="tok-comment"># green LED<\/span>/);
});

test('Multi-line block comments, SV triple strings, and nested Markdown fences carry state cleanly and escape HTML', () => {
  const blockLines = highlightLines([
    '/* start <img onerror=alert(1)>',
    '   middle module sig 8hFF',
    '   end */ always {',
  ], 'lucid');
  assert.equal(blockLines[0].includes('<img'), false);
  assert.match(blockLines[0], /<span class="tok-comment">\/\* start &lt;img/);
  assert.match(blockLines[1], /^<span class="tok-comment">   middle module sig 8hFF<\/span>$/);
  assert.match(blockLines[2], /<span class="tok-comment">   end \*\/<\/span> <span class="tok-kw">always<\/span>/);

  // Lucid DFF member subtraction (counter.d-1) must not treat d-1 as a decimal literal
  const dffSub = highlightLine('counter.d = counter.d-1;', 'lucid');
  assert.match(dffSub, /counter\.d-<span class="tok-number">1<\/span>/);

  // SystemVerilog multi-line triple-quoted string
  const svTriple = highlightLines([
    'string s = """line 1 module',
    'line 2 always_ff',
    'end"""; logic ok;',
  ], 'systemverilog');
  assert.match(svTriple[0], /<span class="tok-string">"""line 1 module<\/span>$/);
  assert.match(svTriple[1], /^<span class="tok-string">line 2 always_ff<\/span>$/);
  assert.match(svTriple[2], /<span class="tok-string">end"""<\/span>; <span class="tok-decl">logic<\/span>/);

  // XDC leading-dot float
  const xdcFloat = highlightLine('create_clock -period .5 [get_ports clk]', 'xdc');
  assert.match(xdcFloat, /<span class="tok-number">\.5<\/span>/);

  // Nested 4-backtick Markdown fence wrapping a 3-backtick block and ~~~ must not close early
  const mdLines = highlightLines([
    '# Demo',
    '````markdown',
    '```lucid',
    'module top (input clk) {}',
    '~~~',
    '```',
    '````',
    '# After',
  ], 'markdown');
  assert.match(mdLines[0], /<span class="tok-module"># Demo<\/span>/);
  assert.match(mdLines[3], /<span class="tok-module">module<\/span>/);
  assert.match(mdLines[7], /<span class="tok-module"># After<\/span>/);

  // Markup tag XSS escaping
  const xml = highlightLine('<div data-x="<script>">ok</div>', 'markup');
  assert.equal(xml.includes('<script>'), false);
  assert.match(xml, /&lt;script&gt;/);

  // Unified diff: unclosed block comment on a deleted line must not corrupt added lines
  const patch = [
    '@@ -1,2 +1,2 @@',
    '-/* old unclosed comment',
    '+module fresh (input clk) {',
    ' always {',
  ].join('\n');
  const patchHtml = renderPatchHtml(patch, { filePath: 'top.luc' });
  assert.match(patchHtml, /<span class="tok-module">module<\/span>/);
  assert.match(patchHtml, /<span class="tok-kw">always<\/span>/);
});
