// TerminalVibe's OpenUI component library (https://github.com/thesysdev/openui). Agents answer with ```openui fences
// of OpenUI Lang; openui.js draws them as DOM. Names and argument order follow OpenUI's own chat library
// (@openuidev/react-ui openuiChatLibrary) so models that know OpenUI write valid code: every component of it, plus
// RecommendationList (image search thumbnails). The schemas only: renderers live in openui.js.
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
const TagBlock = def('TagBlock', 'A row of short tags', { tags: z.array(z.string()), size: z.enum(['sm', 'md', 'lg']).optional() });
const MarkDownRenderer = def('MarkDownRenderer', 'Markdown text; card / sunk set it in a tinted box', {
  textMarkdown: z.string(), variant: z.enum(['clear', 'card', 'sunk']).optional() });
const TextCallout = def('TextCallout', 'Lighter callout: a light tint of its tone behind an optional title and description, no icon', {
  variant: z.enum(['neutral', 'info', 'warning', 'success', 'danger']).optional(), title: z.string().optional(), description: z.string().optional() });
const ImageBlock = def('ImageBlock', 'One picture from a real URL, full width', { src: z.string(), alt: z.string().optional() });
const InlineHeader = def('InlineHeader', 'Compact heading + description labelling a block (lighter than CardHeader)', {
  heading: z.string(), description: z.string().optional() });
const Label = def('Label', 'Small standalone label text', { text: z.string() });
const Icon = def('Icon', 'A lucide icon by kebab-case name (e.g. "rocket", "circle-check"); category picks a fallback ("finance", "travel", "people", "time"…)', {
  name: z.string(), category: z.string().optional() });
const statusTone = z.enum(['neutral', 'info', 'success', 'warning', 'danger']);
const Tag = def('Tag', 'One short tag, optionally with an icon and a status tone', {
  text: z.string(), icon: Icon.ref.optional(), size: z.enum(['sm', 'md', 'lg']).optional(), variant: statusTone.optional() });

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
  labels: z.array(z.string()), values: z.array(z.number()), variant: z.enum(['pie', 'donut']).optional(),
  appearance: z.enum(['circular', 'semiCircular']).optional() });
const HorizontalBarChart = def('HorizontalBarChart', 'Horizontal bars; prefer when category labels are long or for ranked lists', {
  labels: z.array(z.string()), series: z.array(Series.ref), variant: z.enum(['grouped', 'stacked']).optional(),
  xLabel: z.string().optional(), yLabel: z.string().optional() });
const RadarChart = def('RadarChart', 'Spider/web chart; compare several variables across one or more entities', {
  labels: z.array(z.string()), series: z.array(Series.ref) });
const RadialChart = def('RadialChart', 'Concentric radial bars, one ring per label', { labels: z.array(z.string()), values: z.array(z.number()) });
const SingleStackedBarChart = def('SingleStackedBarChart', 'One horizontal bar split into parts of a total', {
  labels: z.array(z.string()), values: z.array(z.number()) });
const Point = def('Point', 'Data point with numeric coordinates (z: optional size)', { x: z.number(), y: z.number(), z: z.number().optional() });
const ScatterSeries = def('ScatterSeries', 'Named dataset', { name: z.string(), points: z.array(Point.ref) });
const ScatterChart = def('ScatterChart', 'X/Y scatter plot; correlations, distributions, clusters', {
  datasets: z.array(ScatterSeries.ref), xLabel: z.string().optional(), yLabel: z.string().optional() });

// ── Buttons and actions ──
const Button = def('Button', 'Clickable button', {
  label: z.string(), action: action().optional(), variant: z.enum(['primary', 'secondary', 'tertiary']).optional(),
  type: z.enum(['normal', 'destructive']).optional() });
const Buttons = def('Buttons', 'Group of Button components', { buttons: z.array(Button.ref), direction: z.enum(['row', 'column']).optional() });
const IconButton = def('IconButton', 'Icon-only button; name is its accessible label', {
  name: z.string(), icon: Icon.ref, action: action().optional(), variant: z.enum(['primary', 'secondary', 'tertiary']).optional(),
  size: z.enum(['extra-small', 'small', 'medium', 'large']).optional(), shape: z.enum(['square', 'circle']).optional() });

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
const SwitchItem = def('SwitchItem', 'Individual switch toggle', {
  label: z.string().optional(), description: z.string().optional(), name: z.string(), defaultChecked: z.boolean().optional() });
const SwitchGroup = def('SwitchGroup', 'Group of on/off switches (value: { [item name]: boolean })', {
  name: z.string(), items: z.array(SwitchItem.ref), variant: z.enum(['clear', 'card', 'sunk']).optional() });
const OptionCard = def('OptionCard', 'Selectable card inside OptionCards: value, title, optional subtitle and an Icon or Image on top', {
  value: z.string(), title: z.string(), subtitle: z.string().optional(), topContent: z.union([Icon.ref, Image.ref]).optional(),
  disabled: z.boolean().optional() });
const OptionCards = def('OptionCards', 'Larger selectable cards for one or many options', { name: z.string(),
  type: z.enum(['single', 'multiple']).optional(), items: z.array(OptionCard.ref), rules,
  defaultValue: z.union([z.string(), z.array(z.string())]).optional() });
const FormControl = def('FormControl', 'Field with label, input component, and optional hint text', { label: z.string(),
  input: z.union([Input.ref, TextArea.ref, Select.ref, DatePicker.ref, Slider.ref, CheckBoxGroup.ref, RadioGroup.ref, Chips.ref,
    OptionCards.ref, SwitchGroup.ref]),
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

// ── Data display ──
const entityRow = z.object({ left: z.string(), right: z.string(), rightVariant: z.enum(['text', 'number']).optional() });
const EntityList = def('EntityList', 'Compact two-column rows of { left, right } (name / value); size "default" also takes a header and footer row', {
  rows: z.array(entityRow), size: z.enum(['small', 'default']).optional(), header: entityRow.optional(), footer: entityRow.optional() });
const EditableTable = def('EditableTable', 'Table the user edits inline, then saves (sends the edited rows). columns: [{ type, key, header, '
  + 'options? }] with type text | number | date-single | select | url (select needs options: [{ value, label }]); data: [{ id, values }] '
  + 'with values in column order', {
  name: z.string(),
  columns: z.array(z.object({ type: z.enum(['text', 'number', 'date-single', 'select', 'url']), key: z.string(), header: z.string(),
    width: z.number().optional(), options: z.array(z.object({ value: z.string(), label: z.string() })).optional() })),
  data: z.array(z.object({ id: z.string(), values: z.array(z.union([z.string(), z.number()])) })) });

// ── Card building blocks (inside card items only) ──
const textProps = { variant: z.enum(['text', 'number']).optional(), value: z.string(), subtext: z.string().optional(),
  subtextVariant: z.enum(['text', 'number', 'metric']).optional(), size: z.enum(['xs', 'sm', 'md', 'lg']).optional() };
const Text = def('Text', 'A value with optional subtext', textProps);
const BoldText = def('BoldText', 'A bold value with optional subtext', textProps);
const IconText = def('IconText', 'Icon beside a title and optional subtitle', { icon: Icon.ref,
  iconVariant: z.enum(['neutral', 'info', 'success', 'warning', 'danger', 'inverted', 'filled', 'soft']).optional(),
  iconSize: z.enum(['xs', 's', 'm', 'l', 'xl', 'sm', 'md', 'lg']).optional(), title: z.string(), subtitle: z.string().optional(),
  bold: z.boolean().optional(), layout: z.enum(['horizontal', 'vertical']).optional() });
const ImageText = def('ImageText', 'Small picture (logo, avatar) beside a title and optional subtitle', { src: z.string(), alt: z.string().optional(),
  title: z.string(), subtitle: z.string().optional(), bold: z.boolean().optional(), layout: z.enum(['horizontal', 'vertical']).optional(),
  imageSize: z.number().optional() });
const ImageTextLarge = def('ImageTextLarge', 'Large picture over a title and optional subtitle', { src: z.string(), alt: z.string().optional(),
  title: z.string(), subtitle: z.string().optional(), bold: z.boolean().optional() });
const trend = z.object({ direction: z.enum(['up', 'down']), value: z.number() });
const MetricIndicatorInline = def('MetricIndicatorInline', 'A metric with optional subtext and trend ({ direction: up|down, value: percent })', {
  value: z.string(), subtext: z.string().optional(), trend: trend.optional() });
const MetricIndicatorWithStrikethrough = def('MetricIndicatorWithStrikethrough', 'A price/metric with the struck-through previous value', {
  value: z.string(), subtext: z.string().optional(), previousValue: z.string().optional(), trend: trend.optional() });

// ── Card blocks: 2+ items of the same shape in a responsive grid (or a carousel); with an action, each card is clickable and
// the action gets the clicked item's fields as context. ──
const blockProps = item => ({ items: z.array(item.ref), layout: z.enum(['grid', 'carousel']).optional(), responsive: z.boolean().optional(),
  action: action().optional(), gap: z.union([z.number(), z.string()]).optional() });
const SnippetCardItem = def('SnippetCardItem', 'Row-style card: a label left (IconText or ImageText), an optional value right (Text or BoldText)', {
  id: z.string().optional(), lhs: z.union([IconText.ref, ImageText.ref]), rhs: z.union([Text.ref, BoldText.ref]).optional() });
const SnippetCardBlock = def('SnippetCardBlock', 'Key/value fact cards', { ...blockProps(SnippetCardItem), layout: z.enum(['grid']).optional() });
const OverviewCardItem = def('OverviewCardItem', 'KPI card: a heading (IconText, ImageText or Text) over an optional MetricIndicatorInline', {
  id: z.string().optional(), top: z.union([IconText.ref, ImageText.ref, Text.ref]), bottom: MetricIndicatorInline.ref.optional() });
const OverviewCardBlock = def('OverviewCardBlock', 'KPI / overview cards', blockProps(OverviewCardItem));
const ContextCardItem = def('ContextCardItem', 'Summary card: a title (string or Tag), a markdown body, an optional gray tint or background image', {
  id: z.string().optional(), title: z.union([z.string(), Tag.ref]), body: z.string().optional(), bgColor: z.enum(['gray']).optional(),
  bgImageSrc: z.string().optional(), bgImageAlt: z.string().optional() });
const ContextCardBlock = def('ContextCardBlock', 'Summary cards', blockProps(ContextCardItem));
const CompositeCardItem = def('CompositeCardItem', 'Rich card: header (IconText, ImageText, ImageTextLarge, Text or Image), body array (Text, '
  + 'BoldText, MetricIndicatorInline, IconText, Image, Bar/Line/AreaChart, ListBlock, TagBlock, EntityList) and footer { price, button }', {
  id: z.string().optional(), header: z.union([IconText.ref, ImageText.ref, ImageTextLarge.ref, Text.ref, Image.ref]).optional(),
  body: z.array(z.union([Text.ref, BoldText.ref, MetricIndicatorInline.ref, IconText.ref, Image.ref, AreaChart.ref, BarChart.ref, LineChart.ref,
    ListBlock.ref, TagBlock.ref, EntityList.ref])).optional(),
  footer: z.object({ price: z.union([BoldText.ref, MetricIndicatorWithStrikethrough.ref]).optional(), button: Button.ref.optional() }).optional() });
const CompositeCardBlock = def('CompositeCardBlock', 'Product / offer cards', blockProps(CompositeCardItem));
const VisualCardItem = def('VisualCardItem', 'Photo-first card: a BoldText body, an optional Tag, a background image (a real URL)', {
  body: BoldText.ref, id: z.string().optional(), bgImageSrc: z.string().optional(), tag: Tag.ref.optional(), bgImageAlt: z.string().optional() });
const VisualCardBlock = def('VisualCardBlock', 'Image-first cards', blockProps(VisualCardItem));

// ── Layout ──
const StepsItem = def('StepsItem', 'title and details text for one step', { title: z.string(), details: z.string() });
const Steps = def('Steps', 'Step-by-step guide', { items: z.array(StepsItem.ref) });
const leaf = [CardHeader, InlineHeader, TextContent, MarkDownRenderer, Callout, TextCallout, Label, Image, ImageBlock, ImageGallery, CodeBlock,
  Separator, TagBlock, Table, EditableTable, EntityList, BarChart, LineChart, AreaChart, HorizontalBarChart, RadarChart, PieChart, RadialChart,
  SingleStackedBarChart, ScatterChart, Form, Buttons, IconButton, Steps, ListBlock, RecommendationList, FollowUpBlock, SnippetCardBlock,
  OverviewCardBlock, ContextCardBlock, CompositeCardBlock, VisualCardBlock].map(c => c.ref);
const AccordionItem = def('AccordionItem', 'value is a unique id, trigger is the section title', {
  value: z.string(), trigger: z.string(), content: z.array(z.union(leaf)) });
const Accordion = def('Accordion', 'Collapsible sections', { items: z.array(AccordionItem.ref) });
const TabItem = def('TabItem', 'value is a unique id, trigger is the tab label, content is an array of components', {
  value: z.string(), trigger: z.string(), content: z.array(z.union([...leaf, Accordion.ref])) });
const Tabs = def('Tabs', 'Tabbed container for alternative views', { items: z.array(TabItem.ref) });
const Carousel = def('Carousel', 'Horizontal scrolling slides; each slide is an array of components, every slide the same shape', {
  children: z.array(z.array(z.union(leaf))), variant: z.enum(['card', 'sunk']).optional() });
const SectionItem = def('SectionItem', 'One section of a SectionBlock: unique value, trigger label, content array', {
  value: z.string(), trigger: z.string(), content: z.array(z.union([...leaf, Tabs.ref, Accordion.ref])) });
const SectionBlock = def('SectionBlock', 'Titled sections, collapsible (isFoldable false: flat headings)', {
  sections: z.array(SectionItem.ref), isFoldable: z.boolean().optional() });
const Card = def('Card', 'Vertical container for all of a block\'s content; children stack top to bottom. Optional sources '
  + '([{ title, url }]) list the pages the answer relies on.', {
  children: z.array(z.union([...leaf, Tabs.ref, Accordion.ref, Carousel.ref, SectionBlock.ref])),
  sources: z.array(z.object({ title: z.string(), url: z.string().optional(), sourceName: z.string().optional() })).optional() });

const groups = [
  { name: 'Content', components: ['CardHeader', 'InlineHeader', 'TextContent', 'MarkDownRenderer', 'Callout', 'TextCallout', 'Label', 'Image',
    'ImageBlock', 'ImageGallery', 'CodeBlock', 'Separator', 'TagBlock', 'Tag', 'Icon'] },
  { name: 'Tables', components: ['Table', 'Col', 'EditableTable', 'EntityList'],
    notes: ['- Use a Table for tabular data, never joined text rows. EntityList for short name / value facts.'] },
  { name: 'Charts', components: ['BarChart', 'LineChart', 'AreaChart', 'HorizontalBarChart', 'RadarChart', 'Series', 'PieChart', 'RadialChart',
    'SingleStackedBarChart', 'ScatterChart', 'ScatterSeries', 'Point'],
    notes: ['- Use a chart for any chart, never text bars or made-up images.'] },
  { name: 'Forms', components: ['Form', 'FormControl', 'Input', 'TextArea', 'Select', 'SelectItem', 'DatePicker', 'Slider', 'CheckBoxGroup',
    'CheckBoxItem', 'RadioGroup', 'RadioItem', 'SwitchGroup', 'SwitchItem', 'Chips', 'ChipItem', 'OptionCards', 'OptionCard'], notes: [
    '- Define EACH FormControl as its own reference. NEVER nest Form inside Form.',
    '- Form requires explicit buttons: Form(name, buttons, fields). The submit button uses @ToAssistant("...").',
    '- rules is an optional object: { required: true, email: true, min: 8, maxLength: 100 }. The renderer shows the error messages.'] },
  { name: 'Buttons', components: ['Button', 'Buttons', 'IconButton'] },
  { name: 'Lists', components: ['ListBlock', 'ListItem', 'RecommendationList', 'Recommendation', 'FollowUpBlock', 'FollowUpItem'], notes: [
    '- Use RecommendationList for suggestions, picks and top-N lists (places, products, restaurants, books, tools).',
    '- A ListItem is clickable only when given an action (5th argument).'] },
  { name: 'Cards', components: ['SnippetCardBlock', 'SnippetCardItem', 'OverviewCardBlock', 'OverviewCardItem', 'ContextCardBlock', 'ContextCardItem',
    'CompositeCardBlock', 'CompositeCardItem', 'VisualCardBlock', 'VisualCardItem', 'Text', 'BoldText', 'IconText', 'ImageText', 'ImageTextLarge',
    'MetricIndicatorInline', 'MetricIndicatorWithStrikethrough'], notes: [
    '- A card block lays out 2+ items of the same structure. Give the block an action to make each card clickable.',
    '- Text, BoldText, IconText, ImageText, ImageTextLarge and MetricIndicator* go INSIDE card items, never directly in the root Card.'] },
  { name: 'Layout', components: ['Card', 'Tabs', 'TabItem', 'Accordion', 'AccordionItem', 'SectionBlock', 'SectionItem', 'Carousel', 'Steps', 'StepsItem'],
    notes: ['- Carousel takes slides, each an array of components: Carousel([[t1, img1], [t2, img2]]).'] },
];
export const library = createLibrary({
  root: 'Card',
  components: [Card, CardHeader, InlineHeader, TextContent, MarkDownRenderer, Callout, TextCallout, Label, Image, ImageBlock, ImageGallery, CodeBlock,
    Separator, TagBlock, Tag, Icon, Table, Col, EditableTable, EntityList, BarChart, LineChart, AreaChart, HorizontalBarChart, RadarChart, Series,
    PieChart, RadialChart, SingleStackedBarChart, ScatterChart, ScatterSeries, Point, Form, FormControl, Input, TextArea, Select, SelectItem,
    DatePicker, Slider, CheckBoxGroup, CheckBoxItem, RadioGroup, RadioItem, SwitchGroup, SwitchItem, Chips, ChipItem, OptionCards, OptionCard,
    Button, Buttons, IconButton, ListBlock, ListItem, FollowUpBlock, FollowUpItem, RecommendationList, Recommendation, SnippetCardBlock,
    SnippetCardItem, OverviewCardBlock, OverviewCardItem, ContextCardBlock, ContextCardItem, CompositeCardBlock, CompositeCardItem, VisualCardBlock,
    VisualCardItem, Text, BoldText, IconText, ImageText, ImageTextLarge, MetricIndicatorInline, MetricIndicatorWithStrikethrough, Steps, StepsItem,
    Tabs, TabItem, Accordion, AccordionItem, SectionBlock, SectionItem, Carousel],
  componentGroups: groups,
});
