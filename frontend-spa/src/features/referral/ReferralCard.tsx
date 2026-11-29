import { useQuery } from '@tanstack/react-query';
import { Copy, Share2 } from 'lucide-react';
import { Button } from '../../components/ui/button';
import { useToast } from '../../hooks/use-toast';
import { fetchMyInviteCode, inviteLink, type ReferralCopy } from './referral';

// The customer's personal invite link. Rendered only when the build enables
// referrals (getReferralCopy), and only once the business-service has handed
// out a code: a closed program, a staff account or a DB without the program all
// answer with an error, and then there is simply no card.
export function ReferralCard({ copy }: { copy: ReferralCopy }) {
  const { toast } = useToast();
  const codeQuery = useQuery({
    queryKey: ['referralCode'],
    queryFn: fetchMyInviteCode,
    retry: false,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
  });
  if (!codeQuery.data) return null;
  const link = inviteLink(codeQuery.data);
  const canShare = typeof navigator !== 'undefined' && typeof navigator.share === 'function';

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(link);
      toast({ title: 'Link copiato' });
    } catch {
      toast({ title: 'Copia non riuscita', description: link });
    }
  };

  const shareLink = async () => {
    try {
      await navigator.share({ title: copy.label, text: copy.description || copy.label, url: link });
    } catch {
      // Dismissed by the customer, or refused by the browser: nothing to say.
    }
  };

  return (
    <section className="mt-8 rounded-xl border border-gray-200/70 bg-white/90 px-5 py-4 shadow-sm backdrop-blur-sm">
      <h2 className="font-semibold text-gray-800">{copy.label}</h2>
      {copy.description && <p className="mt-0.5 text-sm text-gray-600">{copy.description}</p>}
      <p className="mt-3 break-all rounded-lg bg-gray-50 px-3 py-2 font-mono text-sm text-gray-700" data-testid="referral-link">
        {link}
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        <Button type="button" variant="outline" size="sm" onClick={copyLink}>
          <Copy className="mr-2 h-4 w-4" aria-hidden />
          Copia link
        </Button>
        {canShare && (
          <Button type="button" variant="outline" size="sm" onClick={shareLink}>
            <Share2 className="mr-2 h-4 w-4" aria-hidden />
            Condividi
          </Button>
        )}
      </div>
    </section>
  );
}
