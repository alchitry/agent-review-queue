// Lightweight, zero-dependency, multi-line-aware syntax highlighter.
// Ported from Alchitry Labs V2's highlight.rs and official TextMate grammars for
// Lucid, SystemVerilog, Verilog, ACF, XDC, SDC, and PCF, plus Rust, Kotlin, JS/TS,
// Python, Shell, C/C++, Shaders, JSON/ALP, Config/TOML/YAML, HTML/XML, CSS, and Markdown.
// Always escapes raw text via escapeHtml() before emitting <span> tokens.

const DISPLAY_NAMES = Object.freeze({
  lucid: 'Lucid',
  systemverilog: 'SystemVerilog',
  verilog: 'Verilog',
  acf: 'ACF',
  xdc: 'XDC',
  sdc: 'SDC',
  pcf: 'PCF',
  rust: 'Rust',
  kotlin: 'Kotlin',
  js: 'JS / TS',
  python: 'Python',
  shell: 'Shell',
  c: 'C / C++',
  shader: 'Shader',
  json: 'JSON',
  config: 'Config',
  markup: 'XML / HTML',
  css: 'CSS',
  markdown: 'Markdown',
  plain: '',
});

const FENCE_ALIAS = Object.freeze({
  luc: 'lucid',
  lucid: 'lucid',
  sv: 'systemverilog',
  svh: 'systemverilog',
  systemverilog: 'systemverilog',
  v: 'verilog',
  vh: 'verilog',
  verilog: 'verilog',
  acf: 'acf',
  xdc: 'xdc',
  tcl: 'xdc',
  sdc: 'sdc',
  pcf: 'pcf',
  rs: 'rust',
  rust: 'rust',
  kt: 'kotlin',
  kts: 'kotlin',
  kotlin: 'kotlin',
  java: 'kotlin',
  js: 'js',
  mjs: 'js',
  jsx: 'js',
  ts: 'js',
  tsx: 'js',
  javascript: 'js',
  typescript: 'js',
  py: 'python',
  python: 'python',
  sh: 'shell',
  bash: 'shell',
  zsh: 'shell',
  shell: 'shell',
  c: 'c',
  h: 'c',
  cpp: 'c',
  cxx: 'c',
  wgsl: 'shader',
  glsl: 'shader',
  json: 'json',
  alp: 'json',
  toml: 'config',
  yaml: 'config',
  yml: 'config',
  ini: 'config',
  xml: 'markup',
  html: 'markup',
  svg: 'markup',
  css: 'css',
  md: 'markdown',
  markdown: 'markdown',
});

// --- Lucid sets (matching crates/alchitry_gui/src/language/highlight.rs & lucid.tmLanguage.json) ---
const LUCID_MODULE_KW = new Set(['global', 'module', 'testbench', 'hls']);
const LUCID_DECL_KW = new Set([
  'input', 'output', 'inout', 'sig', 'var', 'mem', 'stream', 'dff', 'const', 'enum', 'struct',
]);
const LUCID_TYPE_KW = new Set(['signed', 'fixed', 'float32', 'float16', 'bfloat16']);
const LUCID_CONTROL_KW = new Set([
  'fun', 'test', 'always', 'if', 'else', 'case', 'default', 'repeat', 'while', 'for', 'par', 'pipeline',
]);

// --- Verilog / SystemVerilog sets (matching systemverilog.tmLanguage.json & verilog.tmLanguage.json) ---
const VERILOG_STRUCT_KW = new Set([
  'module', 'macromodule', 'endmodule', 'primitive', 'endprimitive',
  'function', 'endfunction', 'task', 'endtask', 'generate', 'endgenerate',
  'specify', 'endspecify', 'table', 'endtable', 'config', 'endconfig',
  'design', 'instance', 'cell', 'use', 'liblist', 'library', 'incdir', 'include',
]);
const SV_EXTRA_STRUCT_KW = new Set([
  'interface', 'endinterface', 'modport', 'package', 'endpackage',
  'program', 'endprogram', 'class', 'endclass', 'extends', 'implements',
  'typedef', 'enum', 'struct', 'union', 'packed', 'import', 'export',
  'clocking', 'endclocking', 'property', 'endproperty', 'sequence', 'endsequence',
  'covergroup', 'endgroup', 'coverpoint', 'cross', 'bins', 'ignore_bins', 'illegal_bins',
  'checker', 'endchecker', 'constraint', 'let', 'bind', 'timeunit', 'timeprecision',
  'global', 'default_disable',
]);
const VERILOG_CONTROL_KW = new Set([
  'always', 'initial', 'assign', 'deassign', 'force', 'release', 'defparam',
  'if', 'else', 'case', 'casex', 'casez', 'endcase', 'default',
  'for', 'forever', 'while', 'repeat', 'begin', 'end', 'fork', 'join',
  'wait', 'disable', 'posedge', 'negedge', 'edge',
  'ifnone', 'pulsestyle_onevent', 'pulsestyle_ondetect', 'showcancelled', 'noshowcancelled',
]);
const SV_EXTRA_CONTROL_KW = new Set([
  'always_ff', 'always_comb', 'always_latch', 'final',
  'assert', 'assume', 'cover', 'expect', 'restrict',
  'unique', 'unique0', 'priority', 'foreach', 'do', 'break', 'continue', 'return',
  'iff', 'inside', 'with', 'matches', 'tagged', 'wildcard', 'dist', 'solve',
  'before', 'randcase', 'randsequence', 'join_any', 'join_none', 'wait_order',
]);
const VERILOG_DECL_KW = new Set([
  'wire', 'reg', 'integer', 'real', 'realtime', 'time',
  'tri', 'tri0', 'tri1', 'triand', 'trior', 'trireg', 'wand', 'wor', 'uwire',
  'supply0', 'supply1', 'event', 'genvar', 'parameter', 'localparam', 'specparam',
  'input', 'output', 'inout', 'signed', 'unsigned', 'automatic',
  'scalared', 'vectored', 'small', 'medium', 'large',
  'strong0', 'strong1', 'pull0', 'pull1', 'weak0', 'weak1', 'highz0', 'highz1',
]);
const SV_EXTRA_DECL_KW = new Set([
  'logic', 'bit', 'byte', 'shortint', 'int', 'longint', 'shortreal',
  'string', 'chandle', 'void', 'type', 'var', 'interconnect', 'nettype',
  'const', 'static', 'virtual', 'local', 'protected', 'rand', 'randc',
  'ref', 'extern', 'pure', 'context', 'forkjoin', 'soft',
]);
const SV_VALUE_CONST = new Set(['this', 'super', 'null', 'new']);
const VERILOG_PRIMITIVES = new Set([
  'and', 'nand', 'or', 'nor', 'xor', 'xnor', 'not', 'buf',
  'bufif0', 'bufif1', 'notif0', 'notif1', 'nmos', 'pmos', 'cmos',
  'rnmos', 'rpmos', 'rcmos', 'tran', 'tranif0', 'tranif1',
  'rtran', 'rtranif0', 'rtranif1', 'pullup', 'pulldown',
]);

// --- ACF sets (matching crates/alchitry_gui/src/language/highlight.rs & acf.tmLanguage.json) ---
const ACF_DECL_KW = new Set(['pin', 'clock_group']);
const ACF_KW = new Set([
  'UNTIMED', 'SIDE', 'PINOUT', 'PULL', 'STANDARD', 'DRIVE', 'SLEW',
  'FREQUENCY', 'DIFF_TERM', 'INPUT_DELAY', 'OUTPUT_DELAY',
]);
const ACF_CONSTANTS = new Set([
  'TOP', 'BOTTOM', 'V1', 'V2', 'PT_ALPHA', 'UP', 'DOWN', 'KEEP',
  'FAST', 'SLOW', 'TRUE', 'FALSE', 'async', 'exclusive', 'physically_exclusive', 'rise', 'fall',
  'LVCMOS33', 'LVCMOS25', 'LVCMOS18', 'LVCMOS15', 'LVCMOS12', 'LVTTL', 'LVDS', 'LVDS_25',
  'TMDS_33', 'SSTL135', 'SSTL15', 'SSTL18_I', 'SSTL18_II',
]);

// --- XDC / SDC / Tcl constraint sets (matching highlight.rs & xdc/sdc.tmLanguage.json) ---
const TCL_KEYWORDS = new Set([
  'set', 'unset', 'if', 'else', 'elseif', 'for', 'foreach', 'while', 'switch',
  'proc', 'return', 'expr', 'list', 'lindex', 'llength', 'lappend', 'concat',
  'split', 'join', 'string', 'regexp', 'regsub', 'format', 'puts', 'source',
  'incr', 'append', 'dict', 'array', 'global', 'variable', 'namespace', 'eval',
  'uplevel', 'upvar', 'catch', 'error', 'break', 'continue',
]);
const COMMON_CONSTRAINT_CMDS = new Set([
  'create_clock', 'create_generated_clock', 'set_clock_groups', 'set_clock_latency',
  'set_clock_uncertainty', 'set_clock_transition', 'set_clock_sense', 'set_propagated_clock',
  'set_input_delay', 'set_output_delay', 'set_input_transition', 'set_false_path',
  'set_multicycle_path', 'set_max_delay', 'set_min_delay', 'set_disable_timing',
  'set_case_analysis', 'set_load', 'set_max_fanout', 'set_max_transition',
  'set_max_capacitance', 'set_min_capacitance', 'set_max_time_borrow',
  'set_data_check', 'set_units', 'set_hierarchy_separator', 'group_path',
]);
const XDC_CMDS = new Set([
  'set_property', 'reset_property', 'create_pblock', 'add_cells_to_pblock',
  'remove_cells_from_pblock', 'resize_pblock', 'delete_pblocks', 'create_macro',
  'update_macro', 'delete_macros', 'create_debug_core', 'create_debug_port',
  'connect_debug_port', 'set_external_delay', 'set_bus_skew', 'set_max_skew',
  'set_system_jitter', 'set_input_jitter', 'set_operating_conditions',
  'config_timing_corners', 'create_waiver',
]);
const SDC_CMDS = new Set([
  'set_driving_cell', 'set_drive', 'set_max_area', 'set_wire_load_model',
  'set_wire_load_mode', 'set_operating_conditions', 'set_ideal_network',
  'set_dont_touch', 'set_dont_use', 'define_clock', 'define_attribute',
  'define_global_attribute', 'define_io_standard', 'define_false_path',
  'define_multicycle_path', 'define_reg_input_delay', 'define_reg_output_delay',
  'define_input_delay', 'define_output_delay', 'define_clock_delay',
  'define_scope_collection', 'define_current_design',
]);
const COMMON_CONSTRAINT_QUERIES = new Set([
  'get_ports', 'get_pins', 'get_nets', 'get_cells', 'get_clocks',
  'all_inputs', 'all_outputs', 'all_registers', 'all_clocks',
  'all_fanin', 'all_fanout', 'current_design', 'current_instance',
]);
const XDC_QUERIES = new Set([
  'get_property', 'get_bels', 'get_sites', 'get_tiles', 'get_nodes', 'get_pips',
  'get_iobanks', 'get_package_pins', 'get_pblocks', 'get_clock_regions',
  'get_slrs', 'get_debug_cores', 'get_debug_ports', 'get_ips', 'get_bd_cells', 'filter',
]);
const SDC_QUERIES = new Set([
  'get_libs', 'get_lib_cells', 'get_lib_pins', 'get_designs', 'get_timing_paths',
]);
const XDC_PROPERTIES = new Set([
  'PACKAGE_PIN', 'IOSTANDARD', 'LOC', 'BEL', 'SLEW', 'DRIVE', 'PULLUP', 'PULLDOWN',
  'KEEPER', 'DIFF_TERM', 'DIFF_TERM_ADV', 'IN_TERM', 'OUT_TERM', 'IOB', 'ASYNC_REG',
  'DONT_TOUCH', 'MARK_DEBUG', 'KEEP_HIERARCHY', 'MAX_FANOUT', 'RAM_STYLE', 'ROM_STYLE',
  'USE_DSP', 'SHREG_EXTRACT', 'CLOCK_DEDICATED_ROUTE', 'CLOCK_BUFFER_TYPE', 'PROHIBIT',
  'INTERNAL_VREF', 'CONFIG_VOLTAGE', 'CFGBVS', 'CONFIG_MODE', 'CONTAIN_ROUTING',
  'EXCLUDE_PLACEMENT', 'IS_SOFT', 'FIXED_ROUTE', 'IS_ROUTE_FIXED', 'IS_BEL_FIXED',
  'IS_LOC_FIXED', 'ROUTING_MODE',
]);
const CONSTRAINT_CONSTANTS = new Set([
  'TRUE', 'FALSE', 'YES', 'NO', 'ON', 'OFF', 'FAST', 'SLOW', 'HIGH', 'LOW', 'NONE',
  'VCCO', 'GND', 'LVCMOS33', 'LVCMOS25', 'LVCMOS18', 'LVCMOS15', 'LVCMOS12',
  'LVTTL', 'LVDS', 'LVDS_25', 'TMDS_33', 'SSTL135', 'SSTL15', 'SSTL18_I', 'SSTL18_II',
  'HSUL_12', 'HSTL_I', 'HSTL_II', 'HSTL_I_18', 'HSTL_II_18',
  'DIFF_SSTL135', 'DIFF_SSTL15', 'DIFF_HSUL_12', 'DIFF_HSTL_I', 'DIFF_HSTL_II',
  'DIFF_HSTL_I_18', 'DIFF_HSTL_II_18', 'MOBILE_DDR', 'PCI33_3', 'BLVDS_25',
  'MINI_LVDS_25', 'PPDS_25', 'RSDS_25', 'SUB_LVDS', 'TML_33', 'BACKBONE',
  'ANY_CMT_COLUMN', 'ANY_CMT_REGION', 'SPIx1', 'SPIx2', 'SPIx4', 'BPIx8', 'BPIx16',
  'UNTUNED_SPLIT_40', 'UNTUNED_SPLIT_50', 'UNTUNED_SPLIT_60',
  'BLOCK', 'DISTRIBUTED', 'AUTO', 'REGISTERS', 'ULTRA',
]);

// --- PCF sets (matching highlight.rs & pcf.tmLanguage.json) ---
const PCF_CMDS = new Set([
  'set_io', 'set_io_ff', 'set_location', 'set_frequency',
  'set_io_bank', 'set_global_buf', 'set_glb_netwk',
]);
const PCF_CONSTANTS = new Set([
  'yes', 'no', 'true', 'false', 'on', 'off',
  'YES', 'NO', 'TRUE', 'FALSE', 'ON', 'OFF',
  'SB_LVCMOS', 'SB_LVDS_INPUT', 'SB_MDDR', 'SB_SUBLVDS_INPUT',
  'SB_SSTL2_CLASS_2', 'SB_SSTL2_CLASS_1', 'SB_SSTL18_FULL', 'SB_SSTL18_HALF',
  'SB_MDDR10', 'SB_MDDR8', 'SB_MDDR4', 'SB_MDDR2',
  'LVCMOS33', 'LVCMOS25', 'LVCMOS18', 'LVCMOS15', 'LVCMOS12', 'LVTTL', 'LVDS',
]);

// --- General-purpose language keyword sets ---
const LANG_KEYWORDS = {
  rust: new Set([
    'as', 'async', 'await', 'break', 'const', 'continue', 'crate', 'dyn', 'else', 'enum',
    'extern', 'false', 'fn', 'for', 'if', 'impl', 'in', 'let', 'loop', 'match', 'mod',
    'move', 'mut', 'pub', 'ref', 'return', 'self', 'Self', 'static', 'struct', 'super',
    'trait', 'true', 'type', 'unsafe', 'use', 'where', 'while',
  ]),
  kotlin: new Set([
    'abstract', 'actual', 'annotation', 'as', 'break', 'by', 'catch', 'class', 'companion',
    'const', 'constructor', 'continue', 'data', 'do', 'else', 'enum', 'expect', 'false',
    'final', 'finally', 'for', 'fun', 'if', 'import', 'in', 'init', 'inline', 'interface',
    'internal', 'is', 'lateinit', 'null', 'object', 'open', 'operator', 'out', 'override',
    'package', 'private', 'protected', 'public', 'return', 'sealed', 'super', 'suspend',
    'this', 'throw', 'true', 'try', 'typealias', 'val', 'var', 'when', 'while',
  ]),
  js: new Set([
    'async', 'await', 'break', 'case', 'catch', 'class', 'const', 'continue', 'default',
    'delete', 'do', 'else', 'export', 'extends', 'false', 'finally', 'for', 'from',
    'function', 'if', 'import', 'in', 'instanceof', 'interface', 'let', 'new', 'null',
    'of', 'private', 'public', 'readonly', 'return', 'static', 'super', 'switch', 'this',
    'throw', 'true', 'try', 'type', 'typeof', 'undefined', 'var', 'void', 'while', 'yield',
  ]),
  python: new Set([
    'and', 'as', 'assert', 'async', 'await', 'break', 'class', 'continue', 'def', 'del',
    'elif', 'else', 'except', 'False', 'finally', 'for', 'from', 'global', 'if', 'import',
    'in', 'is', 'lambda', 'None', 'nonlocal', 'not', 'or', 'pass', 'raise', 'return',
    'True', 'try', 'while', 'with', 'yield',
  ]),
  shell: new Set([
    'case', 'do', 'done', 'elif', 'else', 'esac', 'export', 'fi', 'for', 'function',
    'if', 'in', 'local', 'readonly', 'return', 'set', 'then', 'unset', 'until', 'while',
  ]),
  c: new Set([
    'auto', 'bool', 'break', 'case', 'char', 'class', 'const', 'constexpr', 'continue',
    'default', 'do', 'double', 'else', 'enum', 'extern', 'false', 'float', 'for', 'if',
    'inline', 'int', 'long', 'namespace', 'new', 'nullptr', 'private', 'protected',
    'public', 'return', 'short', 'signed', 'sizeof', 'static', 'struct', 'switch',
    'template', 'this', 'true', 'typedef', 'typename', 'union', 'unsigned', 'using',
    'virtual', 'void', 'volatile', 'while',
  ]),
  shader: new Set([
    'alias', 'break', 'case', 'const', 'continue', 'default', 'discard', 'else', 'enable',
    'false', 'fn', 'for', 'if', 'in', 'inout', 'layout', 'let', 'loop', 'out', 'override',
    'return', 'struct', 'switch', 'true', 'uniform', 'var', 'void', 'while',
    'vec2', 'vec3', 'vec4', 'mat2x2', 'mat3x3', 'mat4x4', 'mat4', 'f32', 'i32', 'u32', 'bool', 'float', 'int',
  ]),
};

export function detectLanguage(filePath) {
  const lower = String(filePath || '').toLowerCase();
  const name = lower.slice(lower.lastIndexOf('/') + 1);
  const dot = name.lastIndexOf('.');
  const ext = dot > 0 ? name.slice(dot + 1) : '';

  if (ext === 'luc') return 'lucid';
  if (ext === 'sv' || ext === 'svh') return 'systemverilog';
  if (ext === 'v' || ext === 'vh') return 'verilog';
  if (ext === 'acf') return 'acf';
  if (ext === 'xdc' || ext === 'tcl') return 'xdc';
  if (ext === 'sdc') return 'sdc';
  if (ext === 'pcf') return 'pcf';
  if (ext === 'rs') return 'rust';
  if (ext === 'kt' || ext === 'kts' || ext === 'java') return 'kotlin';
  if (['js', 'mjs', 'cjs', 'jsx', 'ts', 'tsx'].includes(ext)) return 'js';
  if (ext === 'py') return 'python';
  if (
    ['sh', 'bash', 'zsh', 'fish'].includes(ext) ||
    ['dockerfile', 'makefile', 'gnumakefile', 'justfile'].includes(name)
  ) {
    return 'shell';
  }
  if (['c', 'h', 'cc', 'cpp', 'hpp', 'cxx', 'hh'].includes(ext)) return 'c';
  if (['wgsl', 'glsl', 'vert', 'frag'].includes(ext)) return 'shader';
  if (['json', 'webmanifest', 'alp'].includes(ext)) return 'json';
  if (['toml', 'yml', 'yaml', 'conf', 'properties', 'ini', 'cfg'].includes(ext)) return 'config';
  if (['xml', 'html', 'htm', 'svg', 'xhtml', 'plist'].includes(ext)) return 'markup';
  if (ext === 'css' || ext === 'scss') return 'css';
  if (ext === 'md' || ext === 'markdown') return 'markdown';
  return 'plain';
}

export function languageDisplayName(lang) {
  return Object.hasOwn(DISPLAY_NAMES, lang) ? DISPLAY_NAMES[lang] : '';
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function span(cls, text) {
  return `<span class="${cls}">${escapeHtml(text)}</span>`;
}

function scanQuotedString(src, start, quote) {
  let j = start + 1;
  while (j < src.length) {
    if (src[j] === '\\') {
      j += 2;
      continue;
    }
    if (src[j] === quote) {
      j++;
      break;
    }
    j++;
  }
  return j;
}

// --- Lucid Highlighter ---

function matchLucidRadixLiteral(word) {
  // Matches crates/lucid_syntax/src/lexer.rs: width + optional s + radix + digits.
  // Bare uppercase forms like B0, D0, H0, HA are CONST_IDs, not radix literals.
  if (/^(?:[1-9][0-9]*s?[hH]|s?h)[0-9a-fA-FxXzZ_]*[0-9a-fA-FxXzZ][0-9a-fA-FxXzZ_]*$/.test(word)) return true;
  if (/^(?:[1-9][0-9]*s?[bB]|s?b)[01xXzZ_]*[01xXzZ][01xXzZ_]*$/.test(word)) return true;
  if (/^(?:[1-9][0-9]*s?[dD]|s?d)[0-9_]*[0-9][0-9_]*$/.test(word)) return true;
  return false;
}

function classifyLucidWord(word) {
  if (LUCID_MODULE_KW.has(word)) return 'tok-module';
  if (LUCID_DECL_KW.has(word)) return 'tok-decl';
  if (LUCID_TYPE_KW.has(word)) return 'tok-type';
  if (LUCID_CONTROL_KW.has(word)) return 'tok-kw';
  if (matchLucidRadixLiteral(word)) return 'tok-number';
  if (/^[0-9][0-9_]*$/.test(word)) return 'tok-number';
  if (/^[A-Z][A-Z0-9_]*$/.test(word)) return 'tok-const';
  if (/^[A-Z][A-Za-z0-9_]*$/.test(word)) return 'tok-type';
  return null;
}

function highlightLucidLine(src, state) {
  let out = '';
  let i = 0;
  let inBlock = Boolean(state?.blockComment);

  while (i < src.length) {
    if (inBlock) {
      const end = src.indexOf('*/', i);
      if (end === -1) {
        out += span('tok-comment', src.slice(i));
        return { html: out, state: { blockComment: true } };
      }
      out += span('tok-comment', src.slice(i, end + 2));
      i = end + 2;
      inBlock = false;
      continue;
    }

    const ch = src[i];
    const next = src[i + 1];

    // Line comment
    if (ch === '/' && next === '/') {
      out += span('tok-comment', src.slice(i));
      break;
    }

    // Block comment
    if (ch === '/' && next === '*') {
      const end = src.indexOf('*/', i + 2);
      if (end === -1) {
        out += span('tok-comment', src.slice(i));
        return { html: out, state: { blockComment: true } };
      }
      out += span('tok-comment', src.slice(i, end + 2));
      i = end + 2;
      continue;
    }

    // Double-quoted string
    if (ch === '"') {
      const end = scanQuotedString(src, i, '"');
      out += span('tok-string', src.slice(i, end));
      i = end;
      continue;
    }

    // Attribute #[...]
    if (ch === '#' && next === '[') {
      const end = src.indexOf(']', i + 2);
      const slice = end === -1 ? src.slice(i) : src.slice(i, end + 1);
      out += span('tok-meta', slice);
      i += slice.length;
      continue;
    }

    // Built-in function $clog2, $width, $signed, etc.
    if (ch === '$' && /[A-Za-z_]/.test(next || '')) {
      let j = i + 2;
      while (j < src.length && /[A-Za-z0-9_]/.test(src[j])) j++;
      out += span('tok-fn', src.slice(i, j));
      i = j;
      continue;
    }

    // Concat c{ and standalone dup x{
    if ((ch === 'c' || ch === 'x') && next === '{') {
      out += span('tok-op', src.slice(i, i + 2));
      i += 2;
      continue;
    }

    // Real number literal (e.g. 3.14, .5, 1e-3, 1.0e+2)
    if (
      (/[0-9]/.test(ch) || (ch === '.' && /[0-9]/.test(next || ''))) &&
      (i === 0 || !/[A-Za-z0-9_]/.test(src[i - 1]))
    ) {
      const realMatch = /^(?:[0-9][0-9_]*\.[0-9][0-9_]*|\.[0-9][0-9_]*)(?:[eE][+-]?[0-9][0-9_]*)?(?![A-Za-z0-9_])|^[0-9][0-9_]*[eE][+-]?[0-9][0-9_]*(?![A-Za-z0-9_])/.exec(
        src.slice(i)
      );
      if (realMatch) {
        out += span('tok-number', realMatch[0]);
        i += realMatch[0].length;
        continue;
      }
    }

    // Signed/negative decimal literal like 8d-1, 8sd-12, sd-5, d-5 (guard against `.d-1` member access)
    if (/[0-9sd]/.test(ch) && (i === 0 || !/[A-Za-z0-9_.]/.test(src[i - 1]))) {
      const negDec = /^(?:[1-9][0-9]*s?[dD]|s?d)-[0-9_]*[0-9][0-9_]*(?=$|[^A-Za-z0-9_]|x\{)/.exec(src.slice(i));
      if (negDec) {
        out += span('tok-number', negDec[0]);
        i += negDec[0].length;
        continue;
      }
    }

    // Words (identifiers, keywords, radix literals, and `<word>x{` dup forms like `4x{b0}`)
    if (/[A-Za-z0-9_]/.test(ch)) {
      let j = i + 1;
      while (j < src.length && /[A-Za-z0-9_]/.test(src[j])) j++;
      let word = src.slice(i, j);
      let hasDup = false;
      if (word.length > 1 && word.endsWith('x') && src[j] === '{') {
        word = word.slice(0, -1);
        hasDup = true;
      }
      const cls = classifyLucidWord(word);
      out += cls ? span(cls, word) : escapeHtml(word);
      if (hasDup) {
        out += span('tok-op', 'x{');
        i = j + 1;
      } else {
        i = j;
      }
      continue;
    }

    // Multi-char operators
    const opMatch = /^(?:<<<|>>>|<<|>>|&&|\|\||==|!=|>=|<=|->|#\()/.exec(src.slice(i));
    if (opMatch) {
      out += span('tok-op', opMatch[0]);
      i += opMatch[0].length;
      continue;
    }

    out += escapeHtml(ch);
    i++;
  }

  return { html: out, state: { blockComment: false } };
}

// --- SystemVerilog / Verilog Highlighter ---

function highlightVerilogLine(src, isSv, state) {
  let out = '';
  let i = 0;
  let inBlock = Boolean(state?.blockComment);
  let inTripleStr = Boolean(state?.tripleString);

  while (i < src.length) {
    if (inBlock) {
      const end = src.indexOf('*/', i);
      if (end === -1) {
        out += span('tok-comment', src.slice(i));
        return { html: out, state: { blockComment: true, tripleString: false } };
      }
      out += span('tok-comment', src.slice(i, end + 2));
      i = end + 2;
      inBlock = false;
      continue;
    }

    if (inTripleStr) {
      const end = src.indexOf('"""', i);
      if (end === -1) {
        out += span('tok-string', src.slice(i));
        return { html: out, state: { blockComment: false, tripleString: true } };
      }
      out += span('tok-string', src.slice(i, end + 3));
      i = end + 3;
      inTripleStr = false;
      continue;
    }

    const ch = src[i];
    const next = src[i + 1];

    // Line comment
    if (ch === '/' && next === '/') {
      out += span('tok-comment', src.slice(i));
      break;
    }

    // Block comment
    if (ch === '/' && next === '*') {
      const end = src.indexOf('*/', i + 2);
      if (end === -1) {
        out += span('tok-comment', src.slice(i));
        return { html: out, state: { blockComment: true, tripleString: false } };
      }
      out += span('tok-comment', src.slice(i, end + 2));
      i = end + 2;
      continue;
    }

    // Synthesis attribute (* keep = "true" *)
    if (ch === '(' && next === '*' && !/^\(\*\s*\)/.test(src.slice(i))) {
      const end = src.indexOf('*)', i + 2);
      const slice = end === -1 ? src.slice(i) : src.slice(i, end + 2);
      out += span('tok-meta', slice);
      i += slice.length;
      continue;
    }

    // SystemVerilog triple-quoted string """..."""
    if (isSv && ch === '"' && next === '"' && src[i + 2] === '"') {
      const end = src.indexOf('"""', i + 3);
      if (end === -1) {
        out += span('tok-string', src.slice(i));
        return { html: out, state: { blockComment: false, tripleString: true } };
      }
      out += span('tok-string', src.slice(i, end + 3));
      i = end + 3;
      continue;
    }

    // Regular string
    if (ch === '"') {
      const end = scanQuotedString(src, i, '"');
      out += span('tok-string', src.slice(i, end));
      i = end;
      continue;
    }

    // Compiler directive / macro (`define, `ifdef, `include, `MACRO)
    if (ch === '`' && /[A-Za-z_]/.test(next || '')) {
      let j = i + 2;
      while (j < src.length && /[A-Za-z0-9_$]/.test(src[j])) j++;
      out += span('tok-meta', src.slice(i, j));
      i = j;
      continue;
    }

    // System task/function ($clog2, $display, $finish, $bits, $signed)
    if (ch === '$' && /[A-Za-z_]/.test(next || '')) {
      let j = i + 2;
      while (j < src.length && /[A-Za-z0-9_$]/.test(src[j])) j++;
      out += span('tok-fn', src.slice(i, j));
      i = j;
      continue;
    }

    // Verilog/SV sized/unsized radix literals, fill literals ('0, '1, 'x, 'z), time literals (10ns), floats, ints
    if (
      (/[0-9]/.test(ch) || ch === '\'') &&
      (i === 0 || !/[A-Za-z0-9_$]/.test(src[i - 1]))
    ) {
      const numMatch =
        /^(?:[0-9][0-9_]*\s*)?'[sS]?[bB][01xXzZ?_]+/.exec(src.slice(i)) ||
        /^(?:[0-9][0-9_]*\s*)?'[sS]?[oO][0-7xXzZ?_]+/.exec(src.slice(i)) ||
        /^(?:[0-9][0-9_]*\s*)?'[sS]?[hH][0-9a-fA-FxXzZ?_]+/.exec(src.slice(i)) ||
        /^(?:[0-9][0-9_]*\s*)?'[sS]?[dD](?:[0-9][0-9_]*|[xXzZ?]_*)/.exec(src.slice(i)) ||
        /^'[01xXzZ](?![A-Za-z0-9_$])/.exec(src.slice(i)) ||
        /^[0-9][0-9_]*(?:\.[0-9][0-9_]*)?(?:ms|us|ns|ps|fs|s)(?![A-Za-z0-9_$])/.exec(src.slice(i)) ||
        /^[0-9][0-9_]*(?:\.[0-9][0-9_]*(?:[eE][+-]?[0-9][0-9_]*)?|[eE][+-]?[0-9][0-9_]*)(?![A-Za-z0-9_$])/.exec(src.slice(i)) ||
        /^[0-9][0-9_]*(?![A-Za-z0-9_$])/.exec(src.slice(i));
      if (numMatch) {
        out += span('tok-number', numMatch[0]);
        i += numMatch[0].length;
        continue;
      }
    }

    // Named port connection `.port_name(`
    if (ch === '.' && /[A-Za-z_]/.test(next || '')) {
      const portMatch = /^\.([A-Za-z_][A-Za-z0-9_$]*)(?=\s*\()/.exec(src.slice(i));
      if (portMatch) {
        out += '.' + span('tok-key', portMatch[1]);
        i += portMatch[0].length;
        continue;
      }
    }

    // Identifiers & keywords
    if (/[A-Za-z_]/.test(ch)) {
      let j = i + 1;
      while (j < src.length && /[A-Za-z0-9_$]/.test(src[j])) j++;
      const word = src.slice(i, j);

      if (VERILOG_STRUCT_KW.has(word) || (isSv && SV_EXTRA_STRUCT_KW.has(word))) {
        out += span('tok-module', word);
      } else if (VERILOG_DECL_KW.has(word) || (isSv && SV_EXTRA_DECL_KW.has(word))) {
        out += span('tok-decl', word);
      } else if (VERILOG_CONTROL_KW.has(word) || (isSv && SV_EXTRA_CONTROL_KW.has(word))) {
        out += span('tok-kw', word);
      } else if (isSv && SV_VALUE_CONST.has(word)) {
        out += span('tok-const', word);
      } else if (VERILOG_PRIMITIVES.has(word)) {
        out += span('tok-fn', word);
      } else if (isSv && src.slice(j, j + 2) === '::') {
        out += span('tok-type', word);
      } else if (/^[A-Z][A-Z0-9_]+$/.test(word)) {
        out += span('tok-const', word);
      } else if (/^[A-Z][A-Za-z0-9_]*$/.test(word) && word.length > 1) {
        out += span('tok-type', word);
      } else {
        out += escapeHtml(word);
      }
      i = j;
      continue;
    }

    out += escapeHtml(ch);
    i++;
  }

  return { html: out, state: { blockComment: false, tripleString: false } };
}

// --- ACF (Alchitry Constraint File) Highlighter ---

function highlightAcfLine(src, state) {
  let out = '';
  let i = 0;
  let inBlock = Boolean(state?.blockComment);
  let nativeDepth = Number(state?.nativeDepth) || 0;

  while (i < src.length) {
    if (inBlock) {
      const end = src.indexOf('*/', i);
      if (end === -1) {
        out += span('tok-comment', src.slice(i));
        return { html: out, state: { blockComment: true, nativeDepth } };
      }
      out += span('tok-comment', src.slice(i, end + 2));
      i = end + 2;
      inBlock = false;
      continue;
    }

    const ch = src[i];
    const next = src[i + 1];

    // Inside native { ... } block: track braces, highlight acf_pin/acf_port, comments, strings, Tcl/XDC commands
    if (nativeDepth > 0) {
      if (ch === '{') {
        nativeDepth++;
        out += escapeHtml(ch);
        i++;
        continue;
      }
      if (ch === '}') {
        nativeDepth--;
        out += escapeHtml(ch);
        i++;
        continue;
      }
      if ((ch === '/' && next === '/') || ch === '#') {
        out += span('tok-comment', src.slice(i));
        break;
      }
      if (ch === '/' && next === '*') {
        const end = src.indexOf('*/', i + 2);
        if (end === -1) {
          out += span('tok-comment', src.slice(i));
          return { html: out, state: { blockComment: true, nativeDepth } };
        }
        out += span('tok-comment', src.slice(i, end + 2));
        i = end + 2;
        continue;
      }
      if (ch === '"') {
        const end = scanQuotedString(src, i, '"');
        out += span('tok-string', src.slice(i, end));
        i = end;
        continue;
      }
      if (/[A-Za-z_]/.test(ch)) {
        let j = i + 1;
        while (j < src.length && /[A-Za-z0-9_.]/.test(src[j])) j++;
        const word = src.slice(i, j);
        if (word === 'acf_pin' || word === 'acf_port') {
          out += span('tok-fn', word);
        } else if (COMMON_CONSTRAINT_CMDS.has(word) || XDC_CMDS.has(word) || PCF_CMDS.has(word)) {
          out += span('tok-kw', word);
        } else if (COMMON_CONSTRAINT_QUERIES.has(word) || XDC_QUERIES.has(word)) {
          out += span('tok-fn', word);
        } else if (isXdcProperty(word)) {
          out += span('tok-type', word);
        } else if (CONSTRAINT_CONSTANTS.has(word)) {
          out += span('tok-const', word);
        } else {
          out += escapeHtml(word);
        }
        i = j;
        continue;
      }
      out += escapeHtml(ch);
      i++;
      continue;
    }

    // Line comment
    if (ch === '/' && next === '/') {
      out += span('tok-comment', src.slice(i));
      break;
    }

    // Block comment
    if (ch === '/' && next === '*') {
      const end = src.indexOf('*/', i + 2);
      if (end === -1) {
        out += span('tok-comment', src.slice(i));
        return { html: out, state: { blockComment: true, nativeDepth } };
      }
      out += span('tok-comment', src.slice(i, end + 2));
      i = end + 2;
      continue;
    }

    // String
    if (ch === '"') {
      const end = scanQuotedString(src, i, '"');
      out += span('tok-string', src.slice(i, end));
      i = end;
      continue;
    }

    // Frequency literal: 100MHz, 12.5kHz, 50Hz, 1GHz
    if (
      (/[0-9]/.test(ch) || (ch === '.' && /[0-9]/.test(next || ''))) &&
      (i === 0 || !/[A-Za-z0-9_]/.test(src[i - 1]))
    ) {
      const freqMatch = /^(?:[0-9]+(?:\.[0-9]+)?|\.[0-9]+)\s*(?:[mMkKgG]?[hH][zZ])\b/.exec(src.slice(i));
      if (freqMatch) {
        out += span('tok-number', freqMatch[0]);
        i += freqMatch[0].length;
        continue;
      }
      const numMatch = /^(?:[0-9]+\.[0-9]*|\.[0-9]+|[0-9]+)(?![A-Za-z0-9_])/.exec(src.slice(i));
      if (numMatch) {
        out += span('tok-number', numMatch[0]);
        i += numMatch[0].length;
        continue;
      }
    }

    // Identifiers, keywords, `native {`, attributes
    if (/[A-Za-z_]/.test(ch)) {
      let j = i + 1;
      while (j < src.length && /[A-Za-z0-9_]/.test(src[j])) j++;
      const word = src.slice(i, j);

      if (word === 'native') {
        const restAfter = src.slice(j);
        const braceMatch = /^(\s*)(\{)/.exec(restAfter);
        if (braceMatch) {
          out += span('tok-module', word) + escapeHtml(braceMatch[1]) + '{';
          nativeDepth = 1;
          i = j + braceMatch[0].length;
          continue;
        }
        out += span('tok-module', word);
      } else if (ACF_DECL_KW.has(word)) {
        out += span('tok-decl', word);
      } else if (ACF_KW.has(word)) {
        out += span('tok-kw', word);
      } else if (ACF_CONSTANTS.has(word)) {
        out += span('tok-const', word);
      } else if (/^\s*\(/.test(src.slice(j))) {
        out += span('tok-key', word);
      } else if (/^(?:[mMkKgG]?[hH][zZ])$/.test(word)) {
        out += span('tok-number', word);
      } else {
        out += escapeHtml(word);
      }
      i = j;
      continue;
    }

    out += escapeHtml(ch);
    i++;
  }

  return { html: out, state: { blockComment: false, nativeDepth } };
}

// --- XDC / SDC (Tcl Constraints) Highlighter ---

function isXdcProperty(word) {
  return (
    XDC_PROPERTIES.has(word) ||
    word.startsWith('BITSTREAM.') ||
    word.startsWith('HD.') ||
    word.startsWith('POST_CRC.') ||
    word.startsWith('STARTUP.')
  );
}

function highlightTclConstraintLine(src, isXdc) {
  let out = '';
  let i = 0;

  while (i < src.length) {
    const ch = src[i];
    const next = src[i + 1];

    // Comment
    if (ch === '#') {
      out += span('tok-comment', src.slice(i));
      break;
    }

    // String
    if (ch === '"') {
      const end = scanQuotedString(src, i, '"');
      out += span('tok-string', src.slice(i, end));
      i = end;
      continue;
    }

    // Tcl variable $var or ${var}
    if (ch === '$') {
      if (next === '{') {
        const end = src.indexOf('}', i + 2);
        const slice = end === -1 ? src.slice(i) : src.slice(i, end + 1);
        out += span('tok-meta', slice);
        i += slice.length;
        continue;
      }
      if (/[A-Za-z0-9_:]/.test(next || '')) {
        let j = i + 2;
        while (j < src.length && /[A-Za-z0-9_:]/.test(src[j])) j++;
        out += span('tok-meta', src.slice(i, j));
        i = j;
        continue;
      }
    }

    // Option flag -name, -period, -waveform, -dict
    if (
      ch === '-' &&
      /[A-Za-z]/.test(next || '') &&
      (i === 0 || /[\s\[{;]/.test(src[i - 1]))
    ) {
      let j = i + 2;
      while (j < src.length && /[A-Za-z0-9_-]/.test(src[j])) j++;
      out += span('tok-decl', src.slice(i, j));
      i = j;
      continue;
    }

    // Numbers (hex, float, leading-dot float like .5, scientific, int)
    if (
      (/[0-9]/.test(ch) ||
        (ch === '.' && /[0-9]/.test(next || '')) ||
        (ch === '-' && /[0-9.]/.test(next || '') && (i === 0 || /[\s\[{;(]/.test(src[i - 1])))) &&
      (i === 0 || !/[A-Za-z0-9_]/.test(src[i - 1]))
    ) {
      const numMatch =
        /^0[xX][0-9a-fA-F]+\b/.exec(src.slice(i)) ||
        /^-?(?:[0-9]+(?:\.[0-9]+)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?(?![A-Za-z0-9_])/.exec(src.slice(i));
      if (numMatch) {
        out += span('tok-number', numMatch[0]);
        i += numMatch[0].length;
        continue;
      }
    }

    // Words (commands, queries, properties, constants)
    if (/[A-Za-z_]/.test(ch)) {
      let j = i + 1;
      while (j < src.length) {
        const c = src[j];
        if (/[A-Za-z0-9_]/.test(c)) {
          j++;
        } else if (
          isXdc &&
          c === '.' &&
          /[A-Z]/.test(src[j + 1] || '') &&
          /^[A-Z0-9_.]+$/.test(src.slice(i, j))
        ) {
          j++;
        } else {
          break;
        }
      }
      const word = src.slice(i, j);
      if (
        COMMON_CONSTRAINT_CMDS.has(word) ||
        TCL_KEYWORDS.has(word) ||
        (isXdc ? XDC_CMDS.has(word) : SDC_CMDS.has(word))
      ) {
        out += span('tok-kw', word);
      } else if (
        COMMON_CONSTRAINT_QUERIES.has(word) ||
        (isXdc ? XDC_QUERIES.has(word) : SDC_QUERIES.has(word))
      ) {
        out += span('tok-fn', word);
      } else if (isXdc && isXdcProperty(word)) {
        out += span('tok-type', word);
      } else if (CONSTRAINT_CONSTANTS.has(word)) {
        out += span('tok-const', word);
      } else {
        out += escapeHtml(word);
      }
      i = j;
      continue;
    }

    out += escapeHtml(ch);
    i++;
  }

  return out;
}

// --- PCF (Lattice iCE40 Physical Constraints) Highlighter ---

function highlightPcfLine(src) {
  let out = '';
  let i = 0;

  while (i < src.length) {
    const ch = src[i];
    const next = src[i + 1];

    if (ch === '#') {
      out += span('tok-comment', src.slice(i));
      break;
    }
    if (ch === '"') {
      const end = scanQuotedString(src, i, '"');
      out += span('tok-string', src.slice(i, end));
      i = end;
      continue;
    }
    if (
      ch === '-' &&
      /[A-Za-z-]/.test(next || '') &&
      (i === 0 || /[\s;]/.test(src[i - 1]))
    ) {
      let j = i + 1;
      while (j < src.length && /[A-Za-z0-9_-]/.test(src[j])) j++;
      out += span('tok-decl', src.slice(i, j));
      i = j;
      continue;
    }
    if (/[0-9]/.test(ch) && (i === 0 || !/[A-Za-z0-9_]/.test(src[i - 1]))) {
      let j = i + 1;
      while (j < src.length && /[A-Za-z0-9_.]/.test(src[j])) j++;
      const token = src.slice(i, j);
      if (/^[0-9]+(?:\.[0-9]+)?$/.test(token)) {
        out += span('tok-number', token);
      } else {
        out += escapeHtml(token);
      }
      i = j;
      continue;
    }
    if (/[A-Za-z_]/.test(ch)) {
      let j = i + 1;
      while (j < src.length && /[A-Za-z0-9_]/.test(src[j])) j++;
      const word = src.slice(i, j);
      if (PCF_CMDS.has(word)) {
        out += span('tok-kw', word);
      } else if (PCF_CONSTANTS.has(word)) {
        out += span('tok-const', word);
      } else {
        out += escapeHtml(word);
      }
      i = j;
      continue;
    }

    out += escapeHtml(ch);
    i++;
  }

  return out;
}

// --- Markup (XML / HTML / SVG) Highlighter ---

function highlightMarkupLine(src, state) {
  let out = '';
  let i = 0;
  let inComment = Boolean(state?.xmlComment);

  while (i < src.length) {
    if (inComment) {
      const end = src.indexOf('-->', i);
      if (end === -1) {
        out += span('tok-comment', src.slice(i));
        return { html: out, state: { xmlComment: true } };
      }
      out += span('tok-comment', src.slice(i, end + 3));
      i = end + 3;
      inComment = false;
      continue;
    }

    if (src.startsWith('<!--', i)) {
      const end = src.indexOf('-->', i + 4);
      if (end === -1) {
        out += span('tok-comment', src.slice(i));
        return { html: out, state: { xmlComment: true } };
      }
      out += span('tok-comment', src.slice(i, end + 3));
      i = end + 3;
      continue;
    }

    if (src[i] === '<') {
      let tagEnd = -1;
      let j = i + 1;
      while (j < src.length) {
        if (src[j] === '"' || src[j] === '\'') {
          const closeQ = src.indexOf(src[j], j + 1);
          j = closeQ === -1 ? src.length : closeQ + 1;
          continue;
        }
        if (src[j] === '>') {
          tagEnd = j;
          break;
        }
        j++;
      }
      if (tagEnd === -1) {
        out += escapeHtml(src.slice(i));
        break;
      }
      const rawTag = src.slice(i, tagEnd + 1);
      out += highlightSingleTag(rawTag);
      i = tagEnd + 1;
      continue;
    }

    const nextTag = src.indexOf('<', i);
    if (nextTag === -1) {
      out += escapeHtml(src.slice(i));
      break;
    }
    out += escapeHtml(src.slice(i, nextTag));
    i = nextTag;
  }

  return { html: out, state: { xmlComment: false } };
}

function highlightSingleTag(tag) {
  const m = /^(<\/?|\<\?|<!)([A-Za-z0-9_:-]+)([\s\S]*?)(\/?>|\?>)$/.exec(tag);
  if (!m) return escapeHtml(tag);
  const [, open, name, attrs, close] = m;
  let attrsOut = '';
  let i = 0;
  while (i < attrs.length) {
    const ch = attrs[i];
    if (ch === '"' || ch === '\'') {
      const closeQ = attrs.indexOf(ch, i + 1);
      const end = closeQ === -1 ? attrs.length : closeQ + 1;
      attrsOut += span('tok-string', attrs.slice(i, end));
      i = end;
    } else if (/[A-Za-z_:]/.test(ch)) {
      let j = i + 1;
      while (j < attrs.length && /[A-Za-z0-9_:-]/.test(attrs[j])) j++;
      attrsOut += span('tok-key', attrs.slice(i, j));
      i = j;
    } else {
      attrsOut += escapeHtml(ch);
      i++;
    }
  }
  return escapeHtml(open) + span('tok-kw', name) + attrsOut + escapeHtml(close);
}

// --- CSS Highlighter ---

function highlightCssLine(src, state) {
  let out = '';
  let i = 0;
  let inBlock = Boolean(state?.blockComment);

  while (i < src.length) {
    if (inBlock) {
      const end = src.indexOf('*/', i);
      if (end === -1) {
        out += span('tok-comment', src.slice(i));
        return { html: out, state: { blockComment: true } };
      }
      out += span('tok-comment', src.slice(i, end + 2));
      i = end + 2;
      inBlock = false;
      continue;
    }

    const ch = src[i];
    if (ch === '/' && src[i + 1] === '*') {
      const end = src.indexOf('*/', i + 2);
      if (end === -1) {
        out += span('tok-comment', src.slice(i));
        return { html: out, state: { blockComment: true } };
      }
      out += span('tok-comment', src.slice(i, end + 2));
      i = end + 2;
      continue;
    }
    if (ch === '"' || ch === '\'') {
      const end = scanQuotedString(src, i, ch);
      out += span('tok-string', src.slice(i, end));
      i = end;
      continue;
    }
    if (ch === '@' && /[A-Za-z-]/.test(src[i + 1] || '')) {
      let j = i + 2;
      while (j < src.length && /[A-Za-z0-9_-]/.test(src[j])) j++;
      out += span('tok-kw', src.slice(i, j));
      i = j;
      continue;
    }
    if (ch === '#') {
      const hex = /^#[0-9a-fA-F]{3,8}\b/.exec(src.slice(i));
      if (hex) {
        out += span('tok-number', hex[0]);
        i += hex[0].length;
        continue;
      }
    }
    if (/[0-9]/.test(ch) && (i === 0 || !/[A-Za-z0-9_-]/.test(src[i - 1]))) {
      const num = /^[0-9]+(?:\.[0-9]+)?(?:px|rem|em|ch|vh|vw|dvh|dvw|svh|svw|lvh|lvw|vmin|vmax|%|ms|s|deg|rad|turn|fr)?(?![A-Za-z0-9_-])/.exec(src.slice(i));
      if (num) {
        out += span('tok-number', num[0]);
        i += num[0].length;
        continue;
      }
    }
    const prop = /^(--[A-Za-z0-9_-]+|[a-z][a-z0-9-]*)(\s*:)/.exec(src.slice(i));
    if (prop && (i === 0 || /[\s{;]/.test(src[i - 1]))) {
      out += span('tok-key', prop[1]) + escapeHtml(prop[2]);
      i += prop[0].length;
      continue;
    }
    out += escapeHtml(ch);
    i++;
  }

  return { html: out, state: { blockComment: false } };
}

// --- Markdown Highlighter (with fenced code block sub-highlighting) ---

function highlightMarkdownLine(src, state) {
  const fenceLang = state?.mdFence || null;
  const fenceMatch = /^(\s{0,3})(`{3,}|~{3,})(.*)$/.exec(src);
  if (fenceMatch) {
    const marker = fenceMatch[2];
    const info = fenceMatch[3].trim();
    if (fenceLang) {
      // Only close when matching opening fence char, at least as long, and no info string
      if (marker[0] === state.fenceChar && marker.length >= state.fenceLen && info === '') {
        return { html: span('tok-meta', src), state: null };
      }
    } else if (marker[0] !== '`' || !info.includes('`')) {
      const rawTag = info.split(/\s+/)[0].toLowerCase();
      const mapped = Object.hasOwn(FENCE_ALIAS, rawTag) ? FENCE_ALIAS[rawTag] : 'plain';
      return {
        html: span('tok-meta', src),
        state: {
          mdFence: mapped,
          fenceChar: marker[0],
          fenceLen: marker.length,
          innerState: null,
        },
      };
    }
  }

  if (fenceLang) {
    const inner = highlightLineWithState(src, fenceLang, state?.innerState || null);
    return {
      html: inner.html,
      state: {
        mdFence: fenceLang,
        fenceChar: state.fenceChar,
        fenceLen: state.fenceLen,
        innerState: inner.state,
      },
    };
  }

  if (/^\s*#{1,6}\s/.test(src)) {
    return { html: span('tok-module', src), state: null };
  }
  if (/^\s*>\s?/.test(src)) {
    return { html: span('tok-comment', src), state: null };
  }

  // Inline code spans `...`
  let out = '';
  let i = 0;
  while (i < src.length) {
    if (src[i] === '`') {
      const end = src.indexOf('`', i + 1);
      if (end !== -1) {
        out += span('tok-string', src.slice(i, end + 1));
        i = end + 1;
        continue;
      }
    }
    out += escapeHtml(src[i]);
    i++;
  }
  return { html: out, state: null };
}

// --- Config (TOML / YAML / Properties / Conf) Highlighter ---

function highlightConfigValue(val) {
  const trimmed = val.trim();
  if (!trimmed) return escapeHtml(val);
  if (/^(true|false|null)$/i.test(trimmed)) {
    return span('tok-const', val);
  }
  if (/^-?\d+(\.\d+)?$/.test(trimmed)) {
    return span('tok-number', val);
  }
  if ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith('\'') && trimmed.endsWith('\''))) {
    return span('tok-string', val);
  }
  return escapeHtml(val);
}

function highlightConfigLine(src) {
  const trimmed = src.trimStart();
  if (trimmed.startsWith('#')) {
    return span('tok-comment', src);
  }
  if (/^\s*\[.+\]\s*$/.test(src)) {
    return span('tok-module', src);
  }
  const eq = /^(\s*)([A-Za-z0-9_.-]+)(\s*[:=]\s*)(.*)$/.exec(src);
  if (eq) {
    return `${escapeHtml(eq[1])}${span('tok-key', eq[2])}${escapeHtml(eq[3])}${highlightConfigValue(eq[4])}`;
  }
  return escapeHtml(src);
}

// --- General C-family / Rust / Kotlin / JS / Python / Shell / JSON / Shader Highlighter ---

function highlightGenericCodeLine(src, lang, state) {
  const hashComment = lang === 'python' || lang === 'shell';
  const keywords = LANG_KEYWORDS[lang] || null;
  let out = '';
  let i = 0;
  let inBlock = !hashComment && Boolean(state?.blockComment);

  while (i < src.length) {
    if (inBlock) {
      const end = src.indexOf('*/', i);
      if (end === -1) {
        out += span('tok-comment', src.slice(i));
        return { html: out, state: { blockComment: true } };
      }
      out += span('tok-comment', src.slice(i, end + 2));
      i = end + 2;
      inBlock = false;
      continue;
    }

    const ch = src[i];
    const next = src[i + 1];

    // Line comments
    if ((!hashComment && ch === '/' && next === '/') || (hashComment && ch === '#')) {
      out += span('tok-comment', src.slice(i));
      break;
    }

    // Block comments
    if (!hashComment && ch === '/' && next === '*') {
      const end = src.indexOf('*/', i + 2);
      if (end === -1) {
        out += span('tok-comment', src.slice(i));
        return { html: out, state: { blockComment: true } };
      }
      out += span('tok-comment', src.slice(i, end + 2));
      i = end + 2;
      continue;
    }

    // Strings
    if (ch === '"' || (ch === '\'' && lang !== 'rust') || (ch === '`' && lang === 'js')) {
      const end = scanQuotedString(src, i, ch);
      const token = src.slice(i, end);
      const isJsonKey = lang === 'json' && /^\s*:/.test(src.slice(end));
      out += span(isJsonKey ? 'tok-key' : 'tok-string', token);
      i = end;
      continue;
    }

    // Rust attributes #[...] / #![...] or C preprocessor #include/#define
    if (lang === 'rust' && ch === '#' && (next === '[' || (next === '!' && src[i + 2] === '['))) {
      const end = src.indexOf(']', i);
      const slice = end === -1 ? src.slice(i) : src.slice(i, end + 1);
      out += span('tok-meta', slice);
      i += slice.length;
      continue;
    }
    if (lang === 'c' && ch === '#' && /^\s*#/.test(src.slice(0, i + 1))) {
      let j = i + 1;
      while (j < src.length && /[A-Za-z_]/.test(src[j])) j++;
      out += span('tok-meta', src.slice(i, j));
      i = j;
      continue;
    }
    if (lang === 'kotlin' && ch === '@' && /[A-Za-z_]/.test(next || '')) {
      let j = i + 2;
      while (j < src.length && /[A-Za-z0-9_]/.test(src[j])) j++;
      out += span('tok-meta', src.slice(i, j));
      i = j;
      continue;
    }

    // Numbers
    if (/[0-9]/.test(ch) && (i === 0 || !/[A-Za-z0-9_]/.test(src[i - 1]))) {
      let j = i + 1;
      while (j < src.length && /[0-9a-fA-FxXoObB_.'uif]/.test(src[j])) j++;
      out += span('tok-number', src.slice(i, j));
      i = j;
      continue;
    }

    // Identifiers, keywords, types, Rust macros
    if (/[A-Za-z_]/.test(ch)) {
      let j = i + 1;
      while (j < src.length && /[A-Za-z0-9_]/.test(src[j])) j++;
      const word = src.slice(i, j);
      if (lang === 'rust' && src[j] === '!') {
        out += span('tok-meta', word + '!');
        i = j + 1;
        continue;
      }
      if (lang === 'json' && (word === 'true' || word === 'false' || word === 'null')) {
        out += span('tok-const', word);
      } else if (keywords && keywords.has(word)) {
        out += span('tok-kw', word);
      } else if (/^[A-Z][A-Z0-9_]+$/.test(word)) {
        out += span('tok-const', word);
      } else if (/^[A-Z][A-Za-z0-9_]*$/.test(word) && word.length > 1) {
        out += span('tok-type', word);
      } else {
        out += escapeHtml(word);
      }
      i = j;
      continue;
    }

    out += escapeHtml(ch);
    i++;
  }

  return { html: out, state: { blockComment: false } };
}

// --- Public API ---

export function highlightLineWithState(text, lang, state = null) {
  const src = String(text ?? '');
  if (!src || lang === 'plain' || src.length > 1000) {
    return { html: escapeHtml(src), state };
  }

  switch (lang) {
    case 'lucid':
      return highlightLucidLine(src, state);
    case 'systemverilog':
      return highlightVerilogLine(src, true, state);
    case 'verilog':
      return highlightVerilogLine(src, false, state);
    case 'acf':
      return highlightAcfLine(src, state);
    case 'xdc':
      return { html: highlightTclConstraintLine(src, true), state: null };
    case 'sdc':
      return { html: highlightTclConstraintLine(src, false), state: null };
    case 'pcf':
      return { html: highlightPcfLine(src), state: null };
    case 'markup':
      return highlightMarkupLine(src, state);
    case 'css':
      return highlightCssLine(src, state);
    case 'markdown':
      return highlightMarkdownLine(src, state);
    case 'config':
      return { html: highlightConfigLine(src), state: null };
    default:
      return highlightGenericCodeLine(src, lang, state);
  }
}

export function highlightLine(text, lang) {
  return highlightLineWithState(text, lang, null).html;
}

export function highlightLines(lines, lang) {
  const out = new Array(lines.length);
  let state = null;
  for (let i = 0; i < lines.length; i++) {
    const res = highlightLineWithState(lines[i], lang, state);
    out[i] = res.html;
    state = res.state;
  }
  return out;
}
