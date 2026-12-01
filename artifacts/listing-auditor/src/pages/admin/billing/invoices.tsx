import { useQuery } from "@tanstack/react-query";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { RefreshCw, Download } from "lucide-react";

interface Invoice {
  id: number;
  userId: string;
  userName?: string | null;
  userEmail?: string | null;
  amount: number;
  currency: string;
  status: string;
  items: Array<{ description: string; amount: number; quantity: number }>;
  dueDate: string | null;
  paidAt: string | null;
  createdAt: string;
}

function invoiceUserLabel(inv: Invoice): string {
  return inv.userName?.trim() || inv.userEmail?.trim() || inv.userId;
}

function fetchInvoices(): Promise<{ invoices: Invoice[]; total: number }> {
  return fetch("/api/admin/invoices").then((r) => r.json());
}

export default function AdminBillingInvoices() {
  const { data, isLoading, refetch } = useQuery({ queryKey: ["admin-invoices"], queryFn: fetchInvoices });
  const invoices = data?.invoices ?? [];

  return (
    <>
      <div className="space-y-6">
        <div className="flex items-center justify-between">
          <h1 className="text-2xl font-bold">Invoices</h1>
          <div className="flex items-center gap-2">
            <Badge variant="outline">Total: {data?.total ?? 0}</Badge>
            <Button variant="outline" size="sm" onClick={() => refetch()}><RefreshCw className="h-4 w-4" /></Button>
          </div>
        </div>
        <Card className="p-4">
          <div className="rounded-md border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>ID</TableHead>
                  <TableHead>User</TableHead>
                  <TableHead>Amount</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Due Date</TableHead>
                  <TableHead>Created</TableHead>
                  <TableHead className="text-right">Receipt</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {isLoading ? (
                  <TableRow><TableCell colSpan={7} className="text-center py-8">Loading...</TableCell></TableRow>
                ) : invoices.length === 0 ? (
                  <TableRow><TableCell colSpan={7} className="text-center py-8 text-muted-foreground">No invoices found.</TableCell></TableRow>
                ) : (
                  invoices.map((inv) => (
                    <TableRow key={inv.id}>
                      <TableCell className="font-medium">#{inv.id}</TableCell>
                      <TableCell className="max-w-[220px]">
                        <div className="min-w-0">
                          <p className="font-medium text-slate-900 truncate" title={invoiceUserLabel(inv)}>
                            {invoiceUserLabel(inv)}
                          </p>
                          {(inv.userName || inv.userEmail) && (
                            <p className="text-xs text-muted-foreground font-mono truncate" title={inv.userId}>
                              {inv.userId}
                            </p>
                          )}
                        </div>
                      </TableCell>
                      <TableCell>${inv.amount.toFixed(2)} {inv.currency}</TableCell>
                      <TableCell><Badge variant={inv.status === "paid" ? "default" : inv.status === "unpaid" ? "secondary" : "destructive"}>{inv.status}</Badge></TableCell>
                      <TableCell className="text-muted-foreground">{inv.dueDate ? new Date(inv.dueDate).toLocaleDateString() : "-"}</TableCell>
                      <TableCell className="text-muted-foreground">{new Date(inv.createdAt).toLocaleDateString()}</TableCell>
                      <TableCell className="text-right">
                        <Button variant="ghost" size="sm" onClick={() => {
                          // Admin receipt endpoint with invoiceId as paymentId fallback
                          window.open(`/api/admin/receipts/${inv.id}`, "_blank");
                        }}>
                          <Download className="h-4 w-4" />
                        </Button>
                      </TableCell>
                    </TableRow>
                  ))
                )}
              </TableBody>
            </Table>
          </div>
        </Card>
      </div>
    </>
  );
}
