/**
 * Linien-Icons (lucide, Strich 1.8). Die Typen von lucide-react-native lösen wegen `moduleSuffixes: .web` auf die
 * Web-Typen von react-native-svg auf und kennen `color` nicht; hier mit eigenem, schmalem Typ bereitgestellt.
 */
import * as L from 'lucide-react-native';
import type { ComponentType } from 'react';

export type IconType = ComponentType<{ size?: number; color?: string; strokeWidth?: number }>;
const i = (x: unknown) => x as IconType;

export const Bell = i(L.Bell);
export const CalendarDays = i(L.CalendarDays);
export const Car = i(L.Car);
export const Check = i(L.Check);
export const ChevronLeft = i(L.ChevronLeft);
export const ChevronRight = i(L.ChevronRight);
export const Clock = i(L.Clock);
export const Contact = i(L.Contact);
export const Info = i(L.Info);
export const LogOut = i(L.LogOut);
export const MapPin = i(L.MapPin);
export const Maximize = i(L.Maximize2);
export const MessageCircle = i(L.MessageCircle);
export const Pencil = i(L.Pencil);
export const Repeat = i(L.Repeat);
export const Search = i(L.Search);
export const Smartphone = i(L.Smartphone);
export const SendHorizontal = i(L.SendHorizontal);
export const User = i(L.User);
export const Users = i(L.Users);
export const House = i(L.House);
export const Building = i(L.Building2);
export const WifiOff = i(L.WifiOff);
export const X = i(L.X);
export const Plus = i(L.Plus);
export const CornerUpLeft = i(L.CornerUpLeft);
export const Timer = i(L.Timer);
export const SmilePlus = i(L.SmilePlus);
export const MoreHorizontal = i(L.Ellipsis);
export const ChevronDown = i(L.ChevronDown);
export const ChevronUp = i(L.ChevronUp);
export const Wrench = i(L.Wrench);
export const TriangleAlert = i(L.TriangleAlert);
export const ListChecks = i(L.ListChecks);
export const ListIcon = i(L.List);
export const BoldIcon = i(L.Bold);
export const ItalicIcon = i(L.Italic);
export const StrikeIcon = i(L.Strikethrough);
export const QuoteIcon = i(L.TextQuote);
export const LettersIcon = i(L.CaseSensitive);
export const Flag = i(L.Flag);
export const History = i(L.History);
export const Newspaper = i(L.Newspaper);
export const Plug = i(L.Plug);
export const Settings = i(L.Settings);
export const ExternalLink = i(L.ExternalLink);
export const Paperclip = i(L.Paperclip);
export const FileText = i(L.FileText);
export const Download = i(L.Download);
export const Trash2 = i(L.Trash2);
export const RouteIcon = i(L.Route);
export const ImageIcon = i(L.Image);
export const Shield = i(L.Shield);
export const Hash = i(L.Hash);
export const Mail = i(L.Mail);
export const KeyRound = i(L.KeyRound);
export const ArrowUp = i(L.ArrowUp);
export const ArrowDown = i(L.ArrowDown);
