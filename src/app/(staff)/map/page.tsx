import { redirect } from 'next/navigation';

/** الخريطة صارت عرضًا داخل صفحة الأسطول */
export default function MapPage() {
  redirect('/vehicles?view=map');
}
