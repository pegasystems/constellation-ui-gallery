import { createContext, useContext } from 'react';

/* Translates a text from localizations.json; {0}, {1}, ... are replaced by the values. */
export type Translate = (text: string, ...values: (string | number)[]) => string;

const format = (text: string, values: (string | number)[]) =>
  values.reduce<string>((result, value, index) => result.split('{' + index + '}').join(String(value)), text);

export const createTranslate =
  (pConnect: typeof PConnect | null): Translate =>
  (text, ...values) => {
    let localized = text;
    try {
      localized = pConnect?.getLocalizedValue?.(text) || text;
    } catch {
      localized = text;
    }
    return format(localized, values);
  };

export const LocalizationContext = createContext<Translate>(createTranslate(null));
export const useTranslate = () => useContext(LocalizationContext);
