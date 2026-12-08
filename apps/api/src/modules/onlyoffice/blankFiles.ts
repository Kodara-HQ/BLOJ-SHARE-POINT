import { zip } from './zip.js';

/** Office formats that "New document" can create (docs/04 §3.7). */
export const BLANK_TYPES = ['docx', 'xlsx', 'pptx'] as const;
export type BlankType = (typeof BLANK_TYPES)[number];

const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const NS_REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const NS_DOC_REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const NS_A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const NS_P = 'http://schemas.openxmlformats.org/presentationml/2006/main';
const REL = (id: string, type: string, target: string) =>
  `<Relationship Id="${id}" Type="${NS_DOC_REL}/${type}" Target="${target}"/>`;
const rels = (...items: string[]) =>
  `${XML}<Relationships xmlns="${NS_REL}">${items.join('')}</Relationships>`;
const types = (overrides: Record<string, string>) =>
  `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
  '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
  '<Default Extension="xml" ContentType="application/xml"/>' +
  Object.entries(overrides)
    .map(([part, type]) => `<Override PartName="${part}" ContentType="${type}"/>`)
    .join('') +
  '</Types>';
const OFFICE = 'application/vnd.openxmlformats-officedocument';

const escapeXml = (s: string) =>
  s.replace(
    /[<>&"']/g,
    (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[c]!,
  );

/** A Word document; `paragraphs` lets tests and the simulated editor produce real edits. */
export function blankDocx(paragraphs: readonly string[] = []): Buffer {
  const body = (paragraphs.length ? paragraphs : [''])
    .map((t) => (t ? `<w:p><w:r><w:t xml:space="preserve">${escapeXml(t)}</w:t></w:r></w:p>` : '<w:p/>'))
    .join('');
  return zip([
    {
      name: '[Content_Types].xml',
      data: types({ '/word/document.xml': `${OFFICE}.wordprocessingml.document.main+xml` }),
    },
    { name: '_rels/.rels', data: rels(REL('rId1', 'officeDocument', 'word/document.xml')) },
    {
      name: 'word/document.xml',
      data:
        `${XML}<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">` +
        `<w:body>${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/>` +
        '<w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="708" w:footer="708" w:gutter="0"/>' +
        '</w:sectPr></w:body></w:document>',
    },
  ]);
}

export function blankXlsx(): Buffer {
  return zip([
    {
      name: '[Content_Types].xml',
      data: types({
        '/xl/workbook.xml': `${OFFICE}.spreadsheetml.sheet.main+xml`,
        '/xl/worksheets/sheet1.xml': `${OFFICE}.spreadsheetml.worksheet+xml`,
      }),
    },
    { name: '_rels/.rels', data: rels(REL('rId1', 'officeDocument', 'xl/workbook.xml')) },
    {
      name: 'xl/workbook.xml',
      data:
        `${XML}<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${NS_DOC_REL}">` +
        '<sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>',
    },
    { name: 'xl/_rels/workbook.xml.rels', data: rels(REL('rId1', 'worksheet', 'worksheets/sheet1.xml')) },
    {
      name: 'xl/worksheets/sheet1.xml',
      data: `${XML}<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData/></worksheet>`,
    },
  ]);
}

const THEME =
  `${XML}<a:theme xmlns:a="${NS_A}" name="Office"><a:themeElements>` +
  '<a:clrScheme name="Office">' +
  '<a:dk1><a:sysClr val="windowText" lastClr="000000"/></a:dk1><a:lt1><a:sysClr val="window" lastClr="FFFFFF"/></a:lt1>' +
  '<a:dk2><a:srgbClr val="1F497D"/></a:dk2><a:lt2><a:srgbClr val="EEECE1"/></a:lt2>' +
  '<a:accent1><a:srgbClr val="4F81BD"/></a:accent1><a:accent2><a:srgbClr val="C0504D"/></a:accent2>' +
  '<a:accent3><a:srgbClr val="9BBB59"/></a:accent3><a:accent4><a:srgbClr val="8064A2"/></a:accent4>' +
  '<a:accent5><a:srgbClr val="4BACC6"/></a:accent5><a:accent6><a:srgbClr val="F79646"/></a:accent6>' +
  '<a:hlink><a:srgbClr val="0000FF"/></a:hlink><a:folHlink><a:srgbClr val="800080"/></a:folHlink>' +
  '</a:clrScheme>' +
  '<a:fontScheme name="Office"><a:majorFont><a:latin typeface="Calibri"/><a:ea typeface=""/><a:cs typeface=""/></a:majorFont>' +
  '<a:minorFont><a:latin typeface="Calibri"/><a:ea typeface=""/><a:cs typeface=""/></a:minorFont></a:fontScheme>' +
  '<a:fmtScheme name="Office">' +
  '<a:fillStyleLst>' +
  '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>'.repeat(3) +
  '</a:fillStyleLst><a:lnStyleLst>' +
  '<a:ln w="9525"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln>'.repeat(3) +
  '</a:lnStyleLst><a:effectStyleLst>' +
  '<a:effectStyle><a:effectLst/></a:effectStyle>'.repeat(3) +
  '</a:effectStyleLst><a:bgFillStyleLst>' +
  '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>'.repeat(3) +
  '</a:bgFillStyleLst></a:fmtScheme></a:themeElements></a:theme>';

const SHAPE_TREE =
  '<p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>' +
  '<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr></p:spTree>';

export function blankPptx(): Buffer {
  const pml = (part: string) => `${OFFICE}.presentationml.${part}+xml`;
  return zip([
    {
      name: '[Content_Types].xml',
      data: types({
        '/ppt/presentation.xml': pml('presentation.main'),
        '/ppt/slideMasters/slideMaster1.xml': pml('slideMaster'),
        '/ppt/slideLayouts/slideLayout1.xml': pml('slideLayout'),
        '/ppt/slides/slide1.xml': pml('slide'),
        '/ppt/theme/theme1.xml': `${OFFICE}.theme+xml`,
      }),
    },
    { name: '_rels/.rels', data: rels(REL('rId1', 'officeDocument', 'ppt/presentation.xml')) },
    {
      name: 'ppt/presentation.xml',
      data:
        `${XML}<p:presentation xmlns:a="${NS_A}" xmlns:r="${NS_DOC_REL}" xmlns:p="${NS_P}">` +
        '<p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>' +
        '<p:sldIdLst><p:sldId id="256" r:id="rId2"/></p:sldIdLst>' +
        '<p:sldSz cx="12192000" cy="6858000"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>',
    },
    {
      name: 'ppt/_rels/presentation.xml.rels',
      data: rels(
        REL('rId1', 'slideMaster', 'slideMasters/slideMaster1.xml'),
        REL('rId2', 'slide', 'slides/slide1.xml'),
        REL('rId3', 'theme', 'theme/theme1.xml'),
      ),
    },
    {
      name: 'ppt/slideMasters/slideMaster1.xml',
      data:
        `${XML}<p:sldMaster xmlns:a="${NS_A}" xmlns:r="${NS_DOC_REL}" xmlns:p="${NS_P}">` +
        `<p:cSld>${SHAPE_TREE}</p:cSld>` +
        '<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>' +
        '<p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst></p:sldMaster>',
    },
    {
      name: 'ppt/slideMasters/_rels/slideMaster1.xml.rels',
      data: rels(
        REL('rId1', 'slideLayout', '../slideLayouts/slideLayout1.xml'),
        REL('rId2', 'theme', '../theme/theme1.xml'),
      ),
    },
    {
      name: 'ppt/slideLayouts/slideLayout1.xml',
      data:
        `${XML}<p:sldLayout xmlns:a="${NS_A}" xmlns:r="${NS_DOC_REL}" xmlns:p="${NS_P}" type="blank">` +
        `<p:cSld name="Blank">${SHAPE_TREE}</p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>`,
    },
    {
      name: 'ppt/slideLayouts/_rels/slideLayout1.xml.rels',
      data: rels(REL('rId1', 'slideMaster', '../slideMasters/slideMaster1.xml')),
    },
    {
      name: 'ppt/slides/slide1.xml',
      data:
        `${XML}<p:sld xmlns:a="${NS_A}" xmlns:r="${NS_DOC_REL}" xmlns:p="${NS_P}">` +
        `<p:cSld>${SHAPE_TREE}</p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`,
    },
    {
      name: 'ppt/slides/_rels/slide1.xml.rels',
      data: rels(REL('rId1', 'slideLayout', '../slideLayouts/slideLayout1.xml')),
    },
    { name: 'ppt/theme/theme1.xml', data: THEME },
  ]);
}

export function blankFile(type: BlankType): Buffer {
  return type === 'docx' ? blankDocx() : type === 'xlsx' ? blankXlsx() : blankPptx();
}
