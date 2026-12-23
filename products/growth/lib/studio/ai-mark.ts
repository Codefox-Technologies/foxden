/**
 * The mark Growth writes into a picture made with AI, because re-drawing with sharp drops the picture service's own
 * credentials: an XMP packet whose IPTC digital source type is "trained algorithmic media", which Meta and Google
 * read. Every copy of such a picture carries it; an uploaded picture never does.
 */
export const AI_SOURCE_TYPE = "http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia";

export const AI_XMP = [
  '<?xpacket begin="" id="W5M0MpCehiHzreSzNTczkc9d"?>',
  '<x:xmpmeta xmlns:x="adobe:ns:meta/">',
  '<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">',
  '<rdf:Description rdf:about="" xmlns:Iptc4xmpExt="http://iptc.org/std/Iptc4xmpExt/2008-02-29/">',
  `<Iptc4xmpExt:DigitalSourceType>${AI_SOURCE_TYPE}</Iptc4xmpExt:DigitalSourceType>`,
  "</rdf:Description>",
  "</rdf:RDF>",
  "</x:xmpmeta>",
  '<?xpacket end="w"?>',
].join("");

export const carriesAiMark = (xmp: Buffer | undefined): boolean => Boolean(xmp && xmp.toString("utf8").includes(AI_SOURCE_TYPE));
