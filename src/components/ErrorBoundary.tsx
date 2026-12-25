import React, {Component} from 'react';
import type {ErrorInfo, ReactNode} from 'react';
import {AlertTriangle, RotateCcw} from 'lucide-react';

interface ErrorBoundaryProps {
  children: ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  friendlyMessage: string;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = {hasError: false, friendlyMessage: ''};
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    let friendly = 'حدث خطأ غير متوقع في التطبيق. يرجى إعادة تحميل الصفحة.';
    try {
      const parsed = JSON.parse(error.message) as {error?: string; operationType?: string};
      if (parsed?.error) {
        if (parsed.error.includes('permission') || parsed.error.includes('insufficient')) {
          friendly = 'تم رفض العملية بسبب صلاحيات الحساب. تأكد من تسجيل الدخول بحساب جوجل الصحيح.';
        } else {
          friendly = `تعذر إتمام عملية المزامنة السحابية (${parsed.operationType || 'بيانات'}).`;
        }
      }
    } catch {
      if (error.message) {
        friendly = 'حدث خطأ غير متوقع أثناء عرض الواجهة. جرّب إعادة تحميل الصفحة.';
      }
    }
    return {hasError: true, friendlyMessage: friendly};
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('App ErrorBoundary caught error:', error, info.componentStack);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div
          dir="rtl"
          className="min-h-screen bg-[#090B10] flex items-center justify-center p-4"
        >
          <div className="w-full max-w-md bg-[#11151E] border border-white/[0.08] rounded-2xl p-6 text-center space-y-4">
            <div className="mx-auto w-11 h-11 rounded-xl bg-red-950/60 border border-red-500/35 text-red-400 flex items-center justify-center">
              <AlertTriangle className="w-5 h-5" />
            </div>
            <h2 className="text-lg font-bold text-slate-100">تعذر إكمال العملية</h2>
            <p className="text-xs text-slate-300 leading-relaxed">{this.state.friendlyMessage}</p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-amber-500 text-slate-950 text-xs font-extrabold hover:bg-amber-400 cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>إعادة تحميل الاستوديو</span>
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
