/**
 * VTK PM-result extractor: converts a `vtk_viewer_data` execution result into
 * a `vtk-model` geometry-tree script ready for `commitScriptNode`.
 */
import {
  buildVtkModelScript,
  decodeVtkModelText,
  type VtkModelFormat,
} from './vtk-model';
import type {
  ExtractableResult,
  ExtractedReferenceNode,
  ResultExtractorBinding,
} from '../ui/result-extractor-registry';

export const VTK_VIEWER_DOMAIN_ID = 'vtk_viewer_data';

/** VTK viewer domain_type -> vtk-model file format. */
export const VTK_RESULT_DOMAIN_FORMATS: Readonly<Record<string, VtkModelFormat>> = {
  Rectilinear_Grid: 'vtr',
  Image_Data: 'vti',
  Poly_Data: 'vtp',
  Unstructured_Grid: 'vtu',
  Structured_Grid: 'vts',
};

export const VTK_RESULT_DOMAIN_TYPES = Object.keys(VTK_RESULT_DOMAIN_FORMATS);

function safeStem(value: string): string {
  return value
    .replace(/\.[^.]+$/, '')
    .replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, '_')
    .replace(/^[. ]+|[. ]+$/g, '')
    .trim()
    .slice(0, 120);
}

export function createVtkResultExtractor(): ResultExtractorBinding {
  return {
    extractorId: 'vtk-model',
    extract(item: ExtractableResult): ExtractedReferenceNode[] {
      if (item.domainId !== VTK_VIEWER_DOMAIN_ID) return [];
      const format = VTK_RESULT_DOMAIN_FORMATS[item.domainType];
      if (!format) return [];
      const domainObject = item.value.domain_obj;
      if (
        typeof domainObject !== 'object' ||
        domainObject === null ||
        Array.isArray(domainObject)
      ) {
        throw new Error('The VTK result has no domain_obj payload.');
      }
      const data = (domainObject as Record<string, unknown>).data;
      if (typeof data !== 'string' || !data.trim()) {
        throw new Error('The VTK result domain_obj.data payload is empty.');
      }
      const bytes = decodeVtkModelText(data, format);
      const rawName =
        item.name.trim() ||
        (typeof item.value.name === 'string' && item.value.name.trim()) ||
        `${item.domainType} ${format.toUpperCase()}`;
      const stem = safeStem(rawName) || `VTK_${item.domainType}`;
      const fileName = `${stem}.${format}`;
      const script = buildVtkModelScript(fileName, format, bytes, {
        scale: 1,
        upAxis: 'z',
      });
      return [{ type: 'vtk-model', name: rawName, script }];
    },
  };
}