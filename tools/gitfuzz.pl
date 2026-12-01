#!/usr/bin/env perl
# Writes random file pairs for tools/gitfuzz.sh:  gitfuzz.pl <dir> <count> <seed>
# The shapes are chosen to hit what the line algorithms treat specially: very few
# distinct lines, code-like text with blank lines, braces and indentation (the
# sliding heuristics), moved and duplicated blocks, and large inputs with many
# edits (the cut-off heuristics).
use strict;
my ($dir, $count, $seed) = @ARGV;
srand($seed);
sub pick { $_[int(rand(@_))] }

sub alphabet_lines {   # n lines over k distinct values
  my ($n, $k) = @_;
  map { "line " . int(rand($k)) } 1 .. $n;
}
sub code_lines {
  my ($n) = @_;
  my @out; my $depth = 0;
  while (@out < $n) {
    my $r = rand();
    my $ind = '  ' x $depth;
    if ($r < 0.10) { push @out, ''; }
    elsif ($r < 0.22 && $depth < 4) { push @out, $ind . pick('if (x) {', 'for (;;) {', 'function f' . int(rand(40)) . '() {', 'while (y) {', 'else {'); $depth++; }
    elsif ($r < 0.36 && $depth > 0) { $depth--; push @out, ('  ' x $depth) . '}'; }
    elsif ($r < 0.46) { push @out, $ind . pick('return;', 'break;', 'continue;', '// note', 'i++;'); }
    else { push @out, $ind . pick('a', 'b', 'c', 'total', 'count') . ' = ' . pick('compute', 'load', 'parse', 'find') . '(' . int(rand(300)) . ');'; }
  }
  @out;
}
sub mutate {
  my ($lines, $edits, $fresh) = @_;
  my @b = @$lines;
  for (1 .. $edits) {
    my $n = scalar @b;
    my $r = rand();
    my $at = int(rand($n + 1));
    my $len = 1 + int(rand(rand() < 0.2 ? 30 : 4));
    if ($r < 0.25) { splice(@b, $at, 0, map { $fresh->() } 1 .. $len); }
    elsif ($r < 0.50) { splice(@b, $at, $len) if $n; }
    elsif ($r < 0.70) { splice(@b, $at, $len, map { $fresh->() } 1 .. 1 + int(rand(4))) if $n; }
    elsif ($r < 0.82) { if ($n) { my @blk = splice(@b, $at, $len); splice(@b, int(rand(@b + 1)), 0, @blk); } }   # move
    elsif ($r < 0.92) { if ($n) { my @blk = @b[$at .. ($at + $len - 1 < $n - 1 ? $at + $len - 1 : $n - 1)]; splice(@b, int(rand($n + 1)), 0, @blk); } }   # duplicate
    else { if ($at < $n) { $b[$at] = '  ' . $b[$at]; } }   # re-indent
  }
  @b;
}
for my $i (1 .. $count) {
  my $shape = $i % 10;
  my (@a, @b);
  if ($shape < 3) {            # tiny, very repetitive, unrelated or related
    my $k = 2 + int(rand(6));
    @a = alphabet_lines(int(rand(40)), $k);
    @b = rand() < 0.5 ? alphabet_lines(int(rand(40)), $k) : mutate(\@a, 1 + int(rand(6)), sub { "line " . int(rand($k + 2)) });
  } elsif ($shape < 5) {       # medium, moderately repetitive
    my $k = 10 + int(rand(200));
    @a = alphabet_lines(100 + int(rand(1500)), $k);
    @b = mutate(\@a, 1 + int(rand(60)), sub { "line " . int(rand($k * 2)) });
  } elsif ($shape < 8) {       # code-like
    @a = code_lines(30 + int(rand(1200)));
    my @pool = code_lines(200);
    @b = mutate(\@a, 1 + int(rand(50)), sub { pick(@pool) });
  } elsif ($shape < 9) {       # two independent code-like texts
    @a = code_lines(50 + int(rand(600)));
    @b = code_lines(50 + int(rand(600)));
  } else {                     # large with very many edits
    my $k = 50 + int(rand(3000));
    @a = alphabet_lines(5000 + int(rand(15000)), $k);
    @b = mutate(\@a, 300 + int(rand(3000)), sub { "line " . int(rand($k * 2)) });
  }
  for my $side (['a', \@a], ['b', \@b]) {
    open(my $fh, '>', "$dir/f${i}_$side->[0].txt") or die "cannot write to $dir";
    binmode($fh);
    print $fh map { "$_\n" } @{ $side->[1] };
    close($fh);
  }
}
