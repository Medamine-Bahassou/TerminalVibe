// TerminalVibe's OpenUI component library (https://github.com/thesysdev/openui). Agents answer with ```openui fences
// of OpenUI Lang; openui.js draws them as DOM. Names and argument order follow OpenUI's own chat library
// (@openuidev/react-ui openuiChatLibrary) so models that know OpenUI write valid code, minus the components we don't
// draw, plus RecommendationList (image search thumbnails). The schemas only: renderers live in openui.js.
// Bundled with lang-core into vendor/openui.min.js (global OpenUI), and read by scripts/build-openui.js for the prompt.
import { z } from 'zod/v4';
import { defineComponent, createLibrary, action } from '@openuidev/lang-core';

const def = (name, description, props) => defineComponent({ name, description, props: z.object(props), component: null });
const rules = z.object({
  required: z.boolean().optional(), email: z.boolean().optional(), url: z.boolean().optional(), numeric: z.boolean().optional(),
  min: z.number().optional(), max: z.number().optional(), minLength: z.number().optional(), maxLength: z.number().optional(),
  pattern: z.string().optional(),
}).optional();

// ── Content ──
const CardHeader = def('CardHeader', 'Header with optional title and subtitle', { title: z.string().optional(), subtitle: z.string().optional() });
const TextContent = def('TextContent', 'Text block. Supports markdown.', {
  text: z.string(), size: z.enum(['small', 'default', 'large', 'small-heavy', 'large-heavy']).optional() });
const Callout = def('Callout', 'Callout banner for a status, warning or tip', {
  variant: z.enum(['info', 'warning', 'error', 'success', 'neutral']), title: z.string(), description: z.string() });
const Image = def('Image', 'One picture. src: an https URL or a local file path (absolute, ~/ or relative to the project). '
  + 'Without src, the app searches the web for a picture matching alt (write a short, precise alt like "Annecy canals").', {
  alt: z.string(), src: z.string().optional() });
const ImageGallery = def('ImageGallery', 'Tiled pictures that open in a viewer. Only real image URLs you found, never guessed ones.', {
  images: z.array(z.object({ src: z.string(), alt: z.string().optional(), details: z.string().optional() })) });
const CodeBlock = def('CodeBlock', 'Syntax-highlighted code block', { language: z.string(), codeString: z.string() });
const Separator = def('Separator', 'Visual divider between content sections', {});
const TagBlock = def('TagBlock', 'A row of short tags', { tags: z.array(z.string()) });

// ── Tables and charts ──
const Col = def('Col', 'Column definition: label + data array', {
  label: z.string(), data: z.any(), type: z.enum(['string', 'number']).optional() });
const Table = def('Table', 'Data table, column-oriented. Each Col holds its own data array.', { columns: z.array(Col.ref) });
const Series = def('Series', 'One data series; use null for a missing value', { category: z.string(), values: z.array(z.number().nullable()) });
const chart2d = (name, description, variants) => def(name, description, {
  labels: z.array(z.string()), series: z.array(Series.ref), variant: z.enum(variants).optional(),
  xLabel: z.string().optional(), yLabel: z.string().optional(), height: z.number().optional() });
const BarChart = chart2d('BarChart', 'Vertical bars; compare values across categories with one or more series', ['grouped', 'stacked']);
const LineChart = chart2d('LineChart', 'Lines over categories; trends and continuous data over time', ['linear', 'natural', 'step']);
const AreaChart = chart2d('AreaChart', 'Filled area under lines; cumulative totals or volume over time (stacked: layers)', ['linear', 'stacked']);
const PieChart = def('PieChart', 'Circular slices of one total (past 8 slices fold into "Other")', {
  labels: z.array(z.string()), values: z.array(z.number()), variant: z.enum(['pie', 'donut']).optional() });

// ── Buttons and actions ──
const Button = def('Button', 'Clickable button', {
  label: z.string(), action: action().optional(), variant: z.enum(['primary', 'secondary', 'tertiary']).optional(),
  type: z.enum(['normal', 'destructive']).optional() });
const Buttons = def('Buttons', 'Group of Button components', { buttons: z.array(Button.ref), direction: z.enum(['row', 'column']).optional() });

// ── Forms ──
const SelectItem = def('SelectItem', 'Option for Select', { value: z.string(), label: z.string() });
const CheckBoxItem = def('CheckBoxItem', '', { label: z.string(), description: z.string(), name: z.string(), defaultChecked: z.boolean().optional() });
const RadioItem = def('RadioItem', '', { label: z.string(), description: z.string(), value: z.string() });
const ChipItem = def('ChipItem', 'A selectable chip inside Chips', { value: z.string(), label: z.string() });
const Input = def('Input', '', { name: z.string(), placeholder: z.string().optional(),
  type: z.enum(['text', 'email', 'password', 'number', 'url']).optional(), rules });
const TextArea = def('TextArea', '', { name: z.string(), placeholder: z.string().optional(), rows: z.number().optional(), rules });
const Select = def('Select', '', { name: z.string(), items: z.array(SelectItem.ref), placeholder: z.string().optional(), rules });
const DatePicker = def('DatePicker', '', { name: z.string(), mode: z.enum(['single', 'range']).optional(), rules });
const Slider = def('Slider', 'Numeric slider', { name: z.string(), variant: z.enum(['continuous', 'discrete']), min: z.number(), max: z.number(),
  step: z.number().optional(), defaultValue: z.array(z.number()).optional(), label: z.string().optional(), rules });
const CheckBoxGroup = def('CheckBoxGroup', '', { name: z.string(), items: z.array(CheckBoxItem.ref), rules });
const RadioGroup = def('RadioGroup', '', { name: z.string(), items: z.array(RadioItem.ref), defaultValue: z.string().optional(), rules });
const Chips = def('Chips', 'Compact selectable chips for one or many short options', { name: z.string(),
  type: z.enum(['single', 'multiple']).optional(), items: z.array(ChipItem.ref).optional(), rules,
  defaultValue: z.union([z.string(), z.array(z.string())]).optional() });
const FormControl = def('FormControl', 'Field with label, input component, and optional hint text', { label: z.string(),
  input: z.union([Input.ref, TextArea.ref, Select.ref, DatePicker.ref, Slider.ref, CheckBoxGroup.ref, RadioGroup.ref, Chips.ref]),
  hint: z.string().optional() });
const Form = def('Form', 'Form container with fields and explicit action buttons', {
  name: z.string(), buttons: Buttons.ref, fields: z.array(FormControl.ref).optional() });

// ── Lists ──
const ListItem = def('ListItem', 'Item in a ListBlock: a title with an optional subtitle and image; clickable when it has an action', {
  title: z.string(), subtitle: z.string().optional(), image: z.object({ src: z.string(), alt: z.string() }).optional(),
  actionLabel: z.string().optional(), action: action().optional() });
const ListBlock = def('ListBlock', 'A list of items with number or image indicators', {
  items: z.array(ListItem.ref), variant: z.enum(['number', 'image']).optional() });
const FollowUpItem = def('FollowUpItem', 'Clickable follow-up suggestion; sends its text as the user message', { text: z.string() });
const FollowUpBlock = def('FollowUpBlock', 'Clickable follow-up suggestions at the end of a response', { items: z.array(FollowUpItem.ref) });
const Recommendation = def('Recommendation', 'One pick: title (linked to url, the item\'s official page), imageQuery (a short, precise '
  + 'image search such as "Sony WH-1000XM5 headphones": the app finds the thumbnail; never write image URLs), a markdown description '
  + 'and a markdown note such as "**Best for:** nature"', {
  title: z.string(), url: z.string().optional(), imageQuery: z.string().optional(), description: z.string().optional(), note: z.string().optional() });
const RecommendationList = def('RecommendationList', 'Numbered recommendation rows with thumbnails (places, products, books, tools, top-N lists)', {
  items: z.array(Recommendation.ref), numbered: z.boolean().optional() });

// ── Layout ──
const StepsItem = def('StepsItem', 'title and details text for one step', { title: z.string(), details: z.string() });
const Steps = def('Steps', 'Step-by-step guide', { items: z.array(StepsItem.ref) });
const leaf = [CardHeader, TextContent, Callout, Image, ImageGallery, CodeBlock, Separator, TagBlock, Table, BarChart, LineChart,
  AreaChart, PieChart, Form, Buttons, Steps, ListBlock, RecommendationList, FollowUpBlock].map(c => c.ref);
const TabItem = def('TabItem', 'value is a unique id, trigger is the tab label, content is an array of components', {
  value: z.string(), trigger: z.string(), content: z.array(z.union(leaf)) });
const Tabs = def('Tabs', 'Tabbed container for alternative views', { items: z.array(TabItem.ref) });
const AccordionItem = def('AccordionItem', 'value is a unique id, trigger is the section title', {
  value: z.string(), trigger: z.string(), content: z.array(z.union(leaf)) });
const Accordion = def('Accordion', 'Collapsible sections', { items: z.array(AccordionItem.ref) });
const Card = def('Card', 'Vertical container for all of a block\'s content; children stack top to bottom. Optional sources '
  + '([{ title, url }]) list the pages the answer relies on.', {
  children: z.array(z.union([...leaf, Tabs.ref, Accordion.ref])),
  sources: z.array(z.object({ title: z.string(), url: z.string().optional(), sourceName: z.string().optional() })).optional() });

export const library = createLibrary({
  root: 'Card',
  components: [Card, CardHeader, TextContent, Callout, Image, ImageGallery, CodeBlock, Separator, TagBlock, Table, Col,
    BarChart, LineChart, AreaChart, PieChart, Series, Form, FormControl, Input, TextArea, Select, SelectItem, DatePicker,
    Slider, CheckBoxGroup, CheckBoxItem, RadioGroup, RadioItem, Chips, ChipItem, Button, Buttons, ListBlock, ListItem,
    FollowUpBlock, FollowUpItem, RecommendationList, Recommendation, Steps, StepsItem, Tabs, TabItem, Accordion, AccordionItem],
  componentGroups: [
    { name: 'Content', components: ['CardHeader', 'TextContent', 'Callout', 'Image', 'ImageGallery', 'CodeBlock', 'Separator', 'TagBlock'] },
    { name: 'Tables and charts', components: ['Table', 'Col', 'BarChart', 'LineChart', 'AreaChart', 'PieChart', 'Series'],
      notes: ['Use a chart for any chart, never text bars or made-up images. Use a Table for tabular data, never joined text rows.'] },
    { name: 'Forms', components: ['Form', 'FormControl', 'Input', 'TextArea', 'Select', 'SelectItem', 'DatePicker', 'Slider',
      'CheckBoxGroup', 'CheckBoxItem', 'RadioGroup', 'RadioItem', 'Chips', 'ChipItem'], notes: [
      '- Define EACH FormControl as its own reference. NEVER nest Form inside Form.',
      '- Form requires explicit buttons: Form(name, buttons, fields). The submit button uses @ToAssistant("...").',
      '- rules is an optional object: { required: true, email: true, min: 8, maxLength: 100 }. The renderer shows the error messages.'] },
    { name: 'Buttons', components: ['Button', 'Buttons'] },
    { name: 'Lists', components: ['ListBlock', 'ListItem', 'RecommendationList', 'Recommendation', 'FollowUpBlock', 'FollowUpItem'], notes: [
      '- Use RecommendationList for suggestions, picks and top-N lists (places, products, restaurants, books, tools).',
      '- A ListItem is clickable only when given an action (5th argument).'] },
    { name: 'Layout', components: ['Card', 'Tabs', 'TabItem', 'Accordion', 'AccordionItem', 'Steps', 'StepsItem'] },
  ],
});
